import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { loadLater } from '../later.ts';
import { run } from '../run.ts';
import { useServices } from '../services.tsx';

// What the rest of the app needs to know of the sending. The work itself is in sending.ts, which comes a moment later,
// because the first page has to be small.

interface Sender {
  send: () => Promise<void>;
  forgetConnection: () => void;
}
let current: Sender | undefined;

/** From now on sendNow() wakes this one. Gives the function that takes it back. */
export function setSender(sender: Sender): () => void {
  current = sender;
  return () => {
    if (current === sender) current = undefined;
  };
}

/** Sends what waits, for the whole time that the app is open. */
export function useSending(): void {
  const services = useServices();
  const queries = useQueryClient();
  useEffect(() => {
    let isOver = false;
    let stop = () => {};
    const start = async () => {
      const { startSending } = await loadLater(() => import('./sending.ts'));
      if (!isOver) stop = startSending(services, queries);
    };
    const timer = setTimeout(() => run(start), 1_000);
    return () => {
      isOver = true;
      clearTimeout(timer);
      stop();
    };
  }, [services, queries]);
}

const PATIENCE_MS = 5_000;
/** Tries now. Resolves when nothing more can go out, and after a few seconds at the latest: photos take their time. */
export async function sendNow(): Promise<void> {
  if (current === undefined) return;
  current.forgetConnection();
  await Promise.race([current.send(), new Promise((resolve) => setTimeout(resolve, PATIENCE_MS))]);
}

/** What somebody is changing or deleting at the moment. Otherwise it could go out as it was, and that is final. */
const held = new Set<string>();
export const presentHeld = (): ReadonlySet<string> => held;

/** Keeps something from going out. Call what it gives when the person has decided. */
export function holdBack(id: string): () => void {
  held.add(id);
  return () => {
    held.delete(id);
    run(sendNow);
  };
}
