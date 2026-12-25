import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { createDatabase, type JobSender, withTransaction } from '@app/db';
import { PHOTO_KINDS, PHOTO_STATES, uploadKey } from '@app/domain';
import { PHOTO_TYPES, type PhotoStorage } from '@app/providers';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { errorBodySchema, type ReportError } from '../errors.ts';
import { membershipForItem } from '../items.ts';
import {
  addPhoto,
  changePicture,
  deletePhoto,
  finishUpload,
  makeLinks,
  type PhotoRow,
} from '../photos.ts';

const point = z.tuple([z.number().min(0).max(10_000), z.number().min(0).max(10_000)]);
const corners = z
  .tuple([point, point, point, point])
  .describe('The outer corners of the slab in the photo, clockwise from the top left, in pixels');
const settings = z.strictObject({
  shadowIntensity: z.number().min(0).max(1).default(1),
  softenGlare: z.boolean().default(true),
  bevelHighlight: z.boolean().default(true),
});

export const photoSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(PHOTO_KINDS),
    status: z
      .enum(PHOTO_STATES)
      .describe(
        'waiting: not uploaded yet. processing: a worker makes the picture. rejected: see problem',
      ),
    problem: z.string().nullable(),
    links: z
      .object({
        large: z.url(),
        thumbnail: z.url(),
        original: z
          .url()
          .nullable()
          .describe('Only for a slab: the photo in which the corners are'),
      })
      .nullable()
      .describe(
        `Valid for ${businessConfig.photos.viewLinkMinutes} minutes. null = nothing to show`,
      ),
    corners: corners.nullable().describe('As someone has set them. null: we look for them'),
    settings: settings.nullable(),
    checks: z
      .object({
        corners: z
          .enum(['set', 'found', 'not_found'])
          .nullable()
          .describe('not_found: ask the person to set them. null: this is not a slab'),
      })
      .nullable(),
    createdAt: z.date(),
  })
  .meta({ id: 'Photo' });

const tags = ['Photos'];
const member = { access: { who: 'seller_member', minLevel: 1 } } as const;
const ofItem = z.object({ itemId: z.uuid() });
const ofPhoto = z.object({ itemId: z.uuid(), photoId: z.uuid() });

export interface PhotoRouteOptions {
  pool: Pool;
  storage: PhotoStorage;
  jobs: JobSender;
  reportError: ReportError;
}

export const photoRoutes: FastifyPluginAsyncZod<PhotoRouteOptions> = async (
  app,
  { pool, storage, jobs, reportError },
) => {
  const db = createDatabase(pool);

  async function show(req: FastifyRequest, photo: PhotoRow) {
    const links = await makeLinks(storage, [photo], (error) =>
      reportError(error, { requestId: req.id }),
    );
    return { ...photo, links: links.get(photo.id) ?? null };
  }

  app.post(
    '/items/:itemId/photos',
    {
      config: member,
      schema: {
        summary: 'Add a photo',
        description:
          'Answers with a link. Make the picture smaller on the phone first (2400 pixels on its long ' +
          'side), send it with PUT and the content type, and then call "uploaded". A new front or ' +
          'back replaces the old one once it is ready.',
        tags,
        params: ofItem,
        body: z.strictObject({
          kind: z.enum(PHOTO_KINDS),
          contentType: z.enum(PHOTO_TYPES),
          bytes: z.int().min(1).max(businessConfig.photos.uploadBytes),
        }),
        response: {
          201: z.object({
            photo: photoSchema,
            upload: z.object({
              method: z.literal('PUT'),
              url: z.url().describe('For one upload, within two hours'),
              headers: z.record(z.string(), z.string()),
            }),
          }),
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { itemId } = req.params;
      await membershipForItem(db, req, itemId);
      // The link first: when the storage is down, a try must not take one of the places of the item.
      const place = { id: randomUUID(), itemId, kind: req.body.kind };
      const url = await storage.createUploadLink(uploadKey(place.id));
      const photo = await withTransaction(pool, (tx) => addPhoto(tx, place));
      const headers = { 'content-type': req.body.contentType };
      return reply.code(201).send({
        photo: { ...photo, links: null },
        upload: { method: 'PUT' as const, url, headers },
      });
    },
  );

  app.post(
    '/items/:itemId/photos/:photoId/uploaded',
    {
      config: member,
      schema: {
        summary: 'Say that a photo is uploaded',
        description:
          'A worker then checks it and makes the pictures, within seconds. Look at the item again to ' +
          'see the result. The app can send the corners of a slab when it has found them itself.',
        tags,
        params: ofPhoto,
        body: z.strictObject({ corners: corners.optional(), settings: settings.optional() }),
        response: { 200: photoSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId, photoId } = req.params;
      await membershipForItem(db, req, itemId);
      const change = req.body;
      return show(
        req,
        await withTransaction(pool, (tx) => finishUpload(tx, jobs, itemId, photoId, change)),
      );
    },
  );

  app.patch(
    '/items/:itemId/photos/:photoId',
    {
      config: member,
      schema: {
        summary: 'Set the corners of a slab, or change its studio picture',
        description:
          'The present picture shows until the new one is ready. corners null: find them.',
        tags,
        params: ofPhoto,
        body: z
          .strictObject({ corners: corners.nullable().optional(), settings: settings.optional() })
          .refine((body) => Object.keys(body).length > 0, 'Name at least one change'),
        response: { 200: photoSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId, photoId } = req.params;
      await membershipForItem(db, req, itemId);
      const change = req.body;
      return show(
        req,
        await withTransaction(pool, (tx) => changePicture(tx, jobs, itemId, photoId, change)),
      );
    },
  );

  app.delete(
    '/items/:itemId/photos/:photoId',
    {
      config: member,
      schema: {
        summary: 'Delete a photo',
        tags,
        params: ofPhoto,
        response: { 204: z.null(), 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const { itemId, photoId } = req.params;
      await membershipForItem(db, req, itemId);
      await withTransaction(pool, (tx) => deletePhoto(tx, jobs, itemId, photoId));
      return reply.code(204).send(null);
    },
  );
};
