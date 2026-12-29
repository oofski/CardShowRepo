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

/**
 * A packed answer takes half a megabyte until it is read, and a page with its text as much while it is drawn. The RUNBOOK
 * gives this server 512 of them, so 200 phones that opened the app in the same second ended it.
 */
export const HEAVY_AT_ONCE = 200;

/** Calls `lighten` for each request of a kind that comes while so many others of it have no whole answer yet. */
function limit(
  isCounted: (request: IncomingMessage) => boolean,
  lighten: (request: IncomingMessage) => void,
): void {
  let open = 0;
  onRequest(({ request, response }) => {
    if (!isCounted(request)) return;
    open += 1;
    response.once('close', () => {
      open -= 1;
    });
    if (open > HEAVY_AT_ONCE) lighten(request);
  });
}

/**
 * Sends the others unpacked. Next packs a file anew for each reader. A limit for the connections would keep the people of
 * a full hall out, and a host can pack by itself.
 */
export const packFewAtOnce = (): void =>
  limit(
    () => true,
    ({ headers }) => {
      delete headers['accept-encoding'];
    },
  );

export const IN_A_CROWD = 'x-in-a-crowd';
/** The address of a file has a dot, and that of a page has none. */
const isPage = ({ url = '' }: IncomingMessage) => !/^[^?]*\./.test(url);
/**
 * Draws the others without what the API says (public-api.ts). Such a page is light, and the app asks for itself. This is a
 * line of the request, because Next hands nothing else of ours on to a page.
 */
export const drawFewAtOnce = (): void =>
  limit(isPage, ({ headers }) => {
    headers[IN_A_CROWD] = 'yes';
  });
