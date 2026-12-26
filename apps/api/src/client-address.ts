import { isIP } from 'node:net';

import type { ClientAddress } from '@app/config';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';

import type { ReportError } from './errors.ts';
import { isOwnNetwork, networkOf } from './limits.ts';

/**
 * All visitors seem to come from one machine, so CLIENT_ADDRESS does not fit to the host. Without an address in the
 * report, because it is that of a person or tells how our network is made.
 */
class ClientAddressWrong extends Error {
  constructor() {
    super('CLIENT_ADDRESS does not fit to the host');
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
    logger.error({ problem }, 'CLIENT_ADDRESS does not fit to the host');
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
    // Everybody would share one limit, and a full hall would lock itself out.
    if (isOurs) tellOnce('the address is in a private network');
    return { name: networkOf(address), isOurs };
  };
}
