import { subscribe } from 'node:diagnostics_channel';
import type { Socket } from 'node:net';

/** As for the API. Our longest answer takes 10 seconds to begin, and whoever reads slowly still reads. */
export const SILENT_MS = 60_000;

/**
 * Ends a connection without a byte in either direction. Else whoever asks and does not read keeps it for ever, with what
 * waits in our memory. Next makes the server and has no setting for this, but Node tells of each request.
 */
export const endSilentConnections = (): void =>
  subscribe('http.server.request.start', (message) => {
    const { socket } = message as { socket: Socket }; // as Node describes this channel
    socket.setTimeout(SILENT_MS);
  });
