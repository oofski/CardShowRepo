import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * One address for the app and the API, as a host has it (docs/RUNBOOK.md): /v1/* goes to the API and everything else to the
 * web server. For tests in which one version of the app takes the place of another, or in which a file is missing.
 */
export interface Front {
  url: string;
  /** The web server that answers now. undefined = nobody does. */
  app: string | undefined;
  /** Gives another web server for this path, or null when the file is missing. */
  detour: (path: string) => string | null | undefined;
  close: () => void;
}

export async function startFront(apiUrl: string): Promise<Front> {
  const server = http.createServer((request, response) => {
    const path = request.url ?? '/';
    const other = front.detour(path);
    if (other === null) {
      response.writeHead(404).end();
      return;
    }
    const target = other ?? (path.startsWith('/v1/') ? apiUrl : front.app);
    if (target === undefined) {
      request.socket.destroy();
      return;
    }
    const { method, headers } = request;
    const forwarded = http.request(new URL(path, target), { method, headers });
    forwarded.on('response', (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    forwarded.on('error', () => response.destroy());
    request.pipe(forwarded);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const front: Front = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    app: undefined,
    detour: () => undefined,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
  return front;
}
