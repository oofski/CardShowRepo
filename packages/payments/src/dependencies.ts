import type { JobSender } from '@app/db';
import type { ErrorContext } from '@app/observability';
import type { PaymentProvider } from '@app/providers';
import type { Pool } from 'pg';

/** What the money logic needs. The API and the worker both use it. */
export interface PaymentDependencies {
  pool: Pool;
  payments: PaymentProvider;
  jobs: JobSender;
  /** For what a person has to look at. Only ids and amounts, never who it is. */
  reportError: (error: unknown, context: ErrorContext) => void;
}
