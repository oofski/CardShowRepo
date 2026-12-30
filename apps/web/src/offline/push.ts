import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { ApiError, type Call } from '../api/call.ts';
import { loadChanged } from '../api/queries.ts';
import { repeat } from '../api/repeat.ts';
import { safePath } from '../auth/steps.ts';
import { readOwn, useOwn, writeOwn } from '../kept.ts';
import { useSettings, useWho } from '../person.tsx';
import { go } from '../router.tsx';
import { run } from '../run.ts';
import { useServices } from '../services.tsx';
import { endTesting, testing } from '../world.ts';

export type Push =
  /** The API sends none, or this browser cannot show it. Offer nothing. */
  | { state: 'missing' }
  /** Call turnOn() right after a tap. It throws when that did not work. */
  | { state: 'off'; turnOn: () => Promise<void> }
  | { state: 'on'; turnOff: () => Promise<void> }
  /** Only the settings of the phone can change it. */
  | { state: 'refused' };

/** What the API knows of this phone. Kept for one person, so it is gone with them. */
interface Device {
  id: string;
  /** Whoever has it can write to this phone. It goes to our API and nowhere else. */
  endpoint: string;
  pushKey: string;
  sentAt: number;
}
const DEVICE = 'device';
const WEEK = 7 * 24 * 60 * 60_000;

/** A phone without the app on the home screen can have a service worker and nothing of this. */
const findManager = async (): Promise<PushManager | undefined> =>
  (await navigator.serviceWorker?.getRegistration())?.pushManager;

/** Longer than this nobody waits for the browser. */
const PATIENCE_MS = 15_000;

/** The address of this phone, from the service of the browser. */
async function askBrowser(pushKey: string): Promise<PushSubscriptionJSON> {
  // On a bad connection the service worker did not arrive at the start, and `ready` alone would wait for ever.
  await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  const { pushManager } = await navigator.serviceWorker.ready;
  const before = await pushManager.getSubscription();
  // An address belongs to one key for ever.
  if (before !== null && readOwn<Device>(DEVICE)?.pushKey !== pushKey) await before.unsubscribe();
  const options = { userVisibleOnly: true, applicationServerKey: pushKey };
  return (await pushManager.subscribe(options)).toJSON();
}

/** This phone gets an address, and the API gets to know it. Throws when that takes too long. */
async function subscribe(call: Call, pushKey: string): Promise<void> {
  const tooLong = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('The browser gave no address')), PATIENCE_MS);
  });
  const { endpoint = '', keys } = await Promise.race([askBrowser(pushKey), tooLong]);
  const body = { endpoint, p256dh: keys?.['p256dh'] ?? '', auth: keys?.['auth'] ?? '' };
  const { id } = await repeat(() => call('POST /v1/me/devices', { body }));
  writeOwn(DEVICE, { id, endpoint, pushKey, sentAt: Date.now() } satisfies Device);
}

/**
 * At each start: Safari does not tell when an address has changed, and the API forgets a phone that says nothing for a
 * long time. An address that nobody here has asked for is of somebody before. While testing it is that of the admin.
 */
export async function lookAfterDevice(call: Call, pushKey: string | null): Promise<void> {
  if (testing() !== undefined) return;
  const device = readOwn<Device>(DEVICE);
  if (device === undefined) return stopPush();
  if (pushKey === null || Notification.permission !== 'granted') return;
  const subscription = await (await findManager())?.getSubscription();
  const isKnown =
    subscription?.endpoint === device.endpoint &&
    device.pushKey === pushKey &&
    Math.abs(Date.now() - device.sentAt) < WEEK;
  if (!isKnown) await subscribe(call, pushKey);
}

async function takeOff(call: Call, { id }: Device): Promise<void> {
  try {
    const path = { deviceId: id };
    await call('DELETE /v1/me/devices/{deviceId}', { path }, { keepalive: true });
  } catch (error) {
    // It belongs to somebody else by now, or was silent for too long.
    if (!(error instanceof ApiError) || error.code !== 'not_found') throw error;
  }
}

/** For a sign-out: takes this phone off the list of the person who is signed in. It may fail. */
export async function dropDevice(call: Call): Promise<void> {
  const device = readOwn<Device>(DEVICE);
  if (device !== undefined) await takeOff(call, device);
}

/** For a sign-out: this phone gets nothing more, also when nobody could tell the API. Real news goes on while testing. */
export async function stopPush(): Promise<void> {
  if (testing() !== undefined) return;
  const registration = await navigator.serviceWorker?.getRegistration();
  const old = (await registration?.getNotifications?.()) ?? [];
  for (const notification of old) notification.close();
  await (await registration?.pushManager?.getSubscription())?.unsubscribe();
}

const listeners = new Set<() => void>();
function listen(listener: () => void): () => void {
  listeners.add(listener);
  // They come back from the settings of the phone.
  document.addEventListener('visibilitychange', listener);
  return () => {
    listeners.delete(listener);
    document.removeEventListener('visibilitychange', listener);
  };
}
const readPermission = () =>
  'Notification' in globalThis && 'PushManager' in globalThis && 'serviceWorker' in navigator
    ? Notification.permission
    : undefined;

/** Whether this phone tells about news while the app is closed. */
export function usePush(): Push {
  const { call } = useServices();
  const pushKey = useSettings()?.pushKey ?? null;
  const [device, setDevice] = useOwn<Device | undefined>(DEVICE, undefined);
  const permission = useSyncExternalStore(listen, readPermission, () => undefined);
  if (pushKey === null || permission === undefined) return { state: 'missing' };
  if (permission === 'denied') return { state: 'refused' };
  if (permission === 'granted' && device !== undefined) {
    return {
      state: 'on',
      turnOff: async () => {
        await stopPush(); // first, so that it is over whatever happens to the rest
        setDevice(undefined);
        takeOff(call, device).catch(() => {}); // the API notices at the next message that the address has ended
      },
    };
  }
  return {
    state: 'off',
    turnOn: async () => {
      const answer = await Notification.requestPermission();
      for (const listener of listeners) listener();
      if (answer === 'granted') await subscribe(call, pushKey);
    },
  };
}

const NEWS = ['GET /v1/notifications', 'GET /v1/notifications/count'] as const;

/** What the service worker says, and this phone on the list of the API. For as long as the app is open. */
export function useNewsOnPhone(): void {
  const { call } = useServices();
  const queries = useQueryClient();
  const isLoading = useWho().state === 'loading';
  const pushKey = useSettings()?.pushKey;

  useEffect(() => {
    const container = navigator.serviceWorker;
    if (container === undefined) return;
    const hear = ({ data }: MessageEvent<'news' | { open: string } | undefined>) => {
      const path = typeof data === 'object' ? data.open : undefined;
      if (data !== 'news' && path === undefined) return;
      if (path !== undefined && testing() !== undefined) {
        endTesting(safePath(path)); // it is about the person themselves
        return;
      }
      run(() => loadChanged(queries, NEWS));
      if (path !== undefined) go(safePath(path));
    };
    container.addEventListener('message', hear);
    return () => container.removeEventListener('message', hear);
  }, [queries]);

  useEffect(() => {
    if (isLoading || pushKey === undefined) return;
    lookAfterDevice(call, pushKey).catch(() => {}); // the next start tries again
  }, [call, isLoading, pushKey]);
}
