import { isIP } from 'node:net';

import type { ClientAddress } from '@app/config';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';

import type { ReportError } from './errors.ts';
import { isOwnNetwork, networkOf } from './limits.ts';

/** What the web server calls itself when it asks for a page (apps/web/src/server/public-api.ts). */
const WEB_SERVER = 'card-show-web';

/** We do not see where people come from. It names no address: that is personal, or tells how our network is made. */
class ClientAddressWrong extends Error {
  constructor() {
    super('CLIENT_ADDRESS does not fit this host');
    this.name = 'ClientAddressWrong';
  }
}

export interface ClientNetwork {
  name: string;
  /** Not that of the caller, but of a machine in front of us. */
  isOurs: boolean;
}

export type NetworkReader = (req: FastifyRequest) => ClientNetwork;

export interface ClientAddressOptions {
  clientAddress: ClientAddress;
  /** On a developer's machine everybody comes from the same address, and that is right. */
  isLocal: boolean;
  logger: Pick<FastifyBaseLogger, 'error'>;
  reportError: ReportError;
}

/** Finds the network that a stranger counts for (docs/RUNBOOK.md, "The address of the caller"). */
export function createNetworkReader({
  clientAddress,
  isLocal,
  logger,
  reportError,
}: ClientAddressOptions): NetworkReader {
  const known = new Set<string>();
  function tellOnce(problem: string): void {
    if (known.has(problem)) return;
    known.add(problem);
    logger.error({ problem }, 'CLIENT_ADDRESS does not fit this host');
    reportError(new ClientAddressWrong(), {});
  }

  return (req) => {
    const socketAddress = req.socket.remoteAddress;
    // They have hung up already. That must not be a way to ask without being counted.
    if (socketAddress === undefined) return { name: 'nowhere', isOurs: false };
    const address = clientAddress.from === 'header' ? req.headers[clientAddress.name] : req.ip;
    if (typeof address !== 'string' || isIP(address) === 0) {
      tellOnce('the header has no address');
      return { name: networkOf(socketAddress), isOurs: false };
    }
    const isOurs = !isLocal && isOwnNetwork(address);
    // Everybody would share one limit, and a full hall would lock itself out. But our web server can really be a
    // machine next to us. Whoever only calls themselves like it hides nothing: all others still raise the alarm.
    if (isOurs && !req.headers['user-agent']?.startsWith(WEB_SERVER)) {
      tellOnce('the address is in a private network');
    }
    return { name: networkOf(address), isOurs };
  };
}
