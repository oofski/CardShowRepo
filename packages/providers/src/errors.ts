/** An outside service did not answer as it should. The caller did nothing wrong and can try again. */
export class ProviderUnavailableError extends Error {
  constructor(provider: string, cause: unknown) {
    super(`${provider} cannot be reached or gave an unexpected answer`, { cause });
    this.name = 'ProviderUnavailableError';
  }
}
