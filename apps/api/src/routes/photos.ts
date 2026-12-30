import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { createDatabase, type JobSender, withTransaction } from '@app/db';
import {
  BACKDROPS,
  CORNER_STATES,
  DEFAULT_STUDIO_SETTINGS,
  PHOTO_KINDS,
  PHOTO_STATES,
  PHOTO_WARNINGS,
  uploadKey,
} from '@app/domain';
import { PHOTO_TYPES, type PhotoStorage } from '@app/providers';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { errorBodySchema, type ReportError } from '../errors.ts';
import { idSchema } from '../fields.ts';
import { membershipForItem } from '../items.ts';
import { inWords } from '../openapi.ts';
import { cutSchema, LINK_TIME } from '../photo-links.ts';
import {
  addPhoto,
  CERT_CHECKS,
  changePicture,
  confirmCert,
  deletePhoto,
  findWhiteKey,
  finishUpload,
  loadPhotos,
  noSuchPhoto,
  type PhotoView,
  startWhite,
} from '../photos.ts';

const point = z.tuple([z.number().min(0).max(10_000), z.number().min(0).max(10_000)]).readonly();
const corners = z.tuple([point, point, point, point]).readonly();
// In an answer without limits: a value that we have stored must never keep an inventory from loading.
const anyPoint = z.tuple([z.number(), z.number()]).readonly();
const storedCorners = z.tuple([anyPoint, anyPoint, anyPoint, anyPoint]).readonly();
const CORNERS =
  'The outer corners of the slab, or of a card without one, clockwise, in pixels of the upright';
const FIRST_CORNER =
  'The first one is the top left of the slab and not of the photo: it decides which way is up. Only a ' +
  'link in a code on the label can still turn the slab';
const settings = z.strictObject({
  backdrop: z.enum(BACKDROPS).default(DEFAULT_STUDIO_SETTINGS.backdrop),
  shadowIntensity: z.number().min(0).max(1).default(DEFAULT_STUDIO_SETTINGS.shadowIntensity),
  bevelHighlight: z.boolean().default(DEFAULT_STUDIO_SETTINGS.bevelHighlight),
});

export const photoSchema = z
  .object({
    id: idSchema,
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
          .describe(
            'The front or back of a card as it was uploaded, with everything around it. null = there is ' +
              'none, or it cannot be shown at the moment',
          ),
      })
      .nullable()
      .describe(`${LINK_TIME}. null = nothing to show`),
    cut: cutSchema,
    corners: storedCorners.nullable().describe('As a person has set them. null = we look for them'),
    settings: settings.nullable(),
    checks: z
      .object({
        cornerState: z
          .enum(CORNER_STATES)
          .describe(
            'set or found: there is a studio picture. unsure or not_found: the pictures show the ' +
              'whole photo. Ask the person to set the corners',
          ),
        foundCorners: storedCorners
          .nullable()
          .describe(
            `${CORNERS} original, from the top left of the slab. When unsure, a guess to start from, in ` +
              'the order of the photo: let the person turn the slab',
          ),
        warnings: z
          .array(z.enum(PHOTO_WARNINGS))
          .describe('Reasons to take the photo again. The person can keep it'),
      })
      .nullable()
      .describe('Only for the front and back of a slab'),
    certCheck: z
      .enum(CERT_CHECKS)
      .nullable()
      .describe(
        'Whether the code in this photo has the number of the item. It does not prove that the slab ' +
          'is real. unreadable: ask the person to compare the number, and then call "confirm". ' +
          'differs: a new photo or another number is needed',
      ),
    createdAt: z.date(),
  })
  .meta({ id: 'Photo' });

const NOT_AVAILABLE = 'not_available (the item is reserved or sold, so its photos stay)';
const TOO_MANY =
  `too_many_uploads (${businessConfig.photos.openPerSeller} photos of this seller are not uploaded or not ready ` +
  'yet: use the links that are left, delete photos whose upload has failed, or wait a minute)';
const tags = ['Photos'];
const { photos: limits } = businessConfig.limits.routes;
/** Also for somebody without a shop, and the cards of their own collection. */
const itemOwner = {
  access: { who: 'seller_member', minLevel: 1, evenCollector: true },
} as const;
const ofItem = z.object({ itemId: idSchema });
const ofPhoto = z.object({ itemId: idSchema, photoId: idSchema });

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

  async function show(req: FastifyRequest, photoId: string): Promise<PhotoView> {
    const [photo] = await loadPhotos(db, storage, { photoId }, (error) =>
      reportError(error, { requestId: req.id }),
    );
    if (photo === undefined) throw noSuchPhoto();
    return photo;
  }

  app.post(
    '/items/:itemId/photos',
    {
      config: { ...itemOwner, limit: 'photos' },
      schema: {
        summary: 'Add a photo',
        description:
          'Answers with a link. Make the picture smaller on the phone first (2400 pixels on its long ' +
          'side), send it with PUT and the content type, and then call "uploaded". A new front or ' +
          'back replaces the old one once it is ready. Requests that add or change photos are limited to ' +
          `${inWords(limits)} for each person. The front and back of a slab take four, so about ` +
          `${Math.floor((limits[0]?.max ?? 0) / 4)} slabs go through in a minute. With more, wait after a 429 ` +
          'and go on: nothing is lost. A 409 is too_many_photos (delete one of this item ' +
          `first), ${TOO_MANY} or ${NOT_AVAILABLE}.`,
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
        photo: { ...photo, links: null, cut: null, certCheck: null },
        upload: { method: 'PUT' as const, url, headers },
      });
    },
  );

  app.post(
    '/items/:itemId/photos/:photoId/uploaded',
    {
      config: { ...itemOwner, limit: 'photos' },
      schema: {
        summary: 'Say that a photo is uploaded',
        description:
          'A worker then checks it and makes the pictures, within seconds. Look at the item again to ' +
          'see the result. The app can send the corners of a slab when it has found them itself. A 409 is ' +
          `${NOT_AVAILABLE}.`,
        tags,
        params: ofPhoto,
        body: z.strictObject({
          corners: corners
            .optional()
            .describe(`${CORNERS} photo that was uploaded. ${FIRST_CORNER}`),
          settings: settings.optional(),
        }),
        response: { 200: photoSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId, photoId } = req.params;
      await membershipForItem(db, req, itemId);
      await withTransaction(pool, (tx) => finishUpload(tx, jobs, itemId, photoId, req.body));
      return show(req, photoId);
    },
  );

  app.patch(
    '/items/:itemId/photos/:photoId',
    {
      config: { ...itemOwner, limit: 'photos' },
      schema: {
        summary: 'Set the corners of a card or slab, or change its studio picture',
        description:
          'The present picture shows until the new one is ready, after a few seconds. corners null: find them. A ' +
          '409 is photo_busy (the last change is still being made: try again after a few seconds), not_a_slab ' +
          `(only the front and back of a card have a studio picture, graded or not), ${TOO_MANY} or ${NOT_AVAILABLE}.`,
        tags,
        params: ofPhoto,
        body: z
          .strictObject({
            corners: corners.nullable().optional().describe(`${CORNERS} original. ${FIRST_CORNER}`),
            settings: settings.optional(),
          })
          .refine((body) => Object.keys(body).length > 0, 'Name at least one change'),
        response: { 200: photoSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId, photoId } = req.params;
      await membershipForItem(db, req, itemId);
      await withTransaction(pool, (tx) => changePicture(tx, jobs, itemId, photoId, req.body));
      return show(req, photoId);
    },
  );

  app.post(
    '/items/:itemId/photos/:photoId/white',
    {
      config: { ...itemOwner, limit: 'photos' },
      schema: {
        summary: 'Get the studio picture on white, for other stores',
        description:
          'A JPEG of 1440 x 2200 pixels with at most 450 kB, of the front or back of a card. What buyers see here ' +
          'stays as it is. A 202 says that it is being made, within seconds: ask again after 2 seconds, which starts ' +
          'nothing new. It is deleted after 3 hours, and asking again makes it again. It works for an item that is ' +
          'reserved or sold too. A 409 is photo_busy (the last change is still being made), not_a_slab (only the ' +
          'front and back of a card have a studio picture) or no_studio_picture (set the corners first).',
        tags,
        params: ofPhoto,
        response: {
          200: z.object({
            state: z.literal('ready'),
            url: z.url().describe('The link works for an hour, as long as the picture is there'),
          }),
          202: z.object({ state: z.literal('making') }),
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { itemId, photoId } = req.params;
      await membershipForItem(db, req, itemId);
      const key = await findWhiteKey(db, itemId, photoId);
      // Not over photo-links.ts, which remembers links: this file goes while the photo stays.
      const seconds = businessConfig.photos.viewLinkMinutes * 60;
      const url = (await storage.createViewLinks([key], seconds)).get(key);
      if (url !== undefined) return { state: 'ready' as const, url };
      await withTransaction(pool, (tx) => startWhite(tx, jobs, itemId, photoId));
      return reply.code(202).send({ state: 'making' });
    },
  );

  app.post(
    '/items/:itemId/photos/:photoId/confirm',
    {
      config: itemOwner,
      schema: {
        summary: 'Confirm the certificate number in a photo',
        description:
          'After a person has compared the number on the label with that of the item. It counts until ' +
          'the photo or the number changes. A 409 is version_conflict (the item has another number by now: load ' +
          'it again), cert_differs (the photo shows another number, so one of the two is wrong), not_a_slab or ' +
          `${NOT_AVAILABLE}.`,
        tags,
        params: ofPhoto,
        body: z.strictObject({
          certNumber: z.string().max(20).describe('The number that the person has seen'),
        }),
        response: { 200: photoSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId, photoId } = req.params;
      await membershipForItem(db, req, itemId);
      const { id } = accountOf(req);
      await withTransaction(pool, (tx) =>
        confirmCert(tx, id, itemId, photoId, req.body.certNumber),
      );
      return show(req, photoId);
    },
  );

  app.delete(
    '/items/:itemId/photos/:photoId',
    {
      config: itemOwner,
      schema: {
        summary: 'Delete a photo',
        description:
          'A 409 is photo_required (an item that is sold online needs its front: add a new one, which replaces ' +
          `it, or take the item down first) or ${NOT_AVAILABLE}.`,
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
