/** An outside service did not answer as it should. The caller did nothing wrong and can try again. */
export class ProviderUnavailableError extends Error {
  constructor(provider: string, cause: unknown) {
    super(`${provider} cannot be reached or gave an unexpected answer`, { cause });
    this.name = 'ProviderUnavailableError';
  }
}

/** There is no key, so nobody can ask the service. Not a fault: payments are switched off. */
export class PaymentsOffError extends Error {
  constructor() {
    super('Payments are switched off');
    this.name = 'PaymentsOffError';
  }
}

/** An outside service has answered with a clear no. The same request would be refused again. */
export class ProviderRefusedError extends Error {
  /** The word of the service, such as balance_insufficient. Never its text, which can have personal data. */
  readonly code: string;

  constructor(provider: string, code: string) {
    super(`${provider} refused it: ${code}`);
    this.name = 'ProviderRefusedError';
    this.code = code;
  }
}

/** Someone else sent this, or it was changed or is too old. */
export class InvalidSignatureError extends Error {
  constructor() {
    super('The signature is not valid');
    this.name = 'InvalidSignatureError';
  }
}
