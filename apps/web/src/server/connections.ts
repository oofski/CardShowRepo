import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

/** What Node says at the start of each request, as it describes this channel. Next makes the server and hides it from us. */
interface Started {
  request: IncomingMessage;
  response: ServerResponse;
  socket: Socket;
  server: Server;
}
const onRequest = (listener: (started: Started) => void): void =>
  subscribe('http.server.request.start', (message) => listener(message as Started));

/** As for the API. Our longest answer takes 10 seconds to begin, and whoever reads slowly still reads. */
export const SILENT_MS = 60_000;

/**
 * Ends a connection without a byte in either direction. Else whoever asks and does not read keeps it for ever, with what
 * waits in our memory.
 */
export const endSilentConnections = (): void =>
  onRequest(({ socket }) => {
    socket.setTimeout(SILENT_MS);
  });

/**
 * Lets the server end soon after it was told to. Next waits until nobody has a connection any more, and a host keeps its
 * own for the next request, up to KEEP_ALIVE_TIMEOUT.
 */
export function letGoAtTheEnd(): void {
  let server: Server | undefined;
  onRequest((started) => {
    ({ server } = started);
  });
  process.once('SIGTERM', () => {
    setInterval(() => server?.closeIdleConnections(), 250).unref();
  });
}
