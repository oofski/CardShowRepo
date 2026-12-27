'use client';
import { useState } from 'react';

import { leave } from '../../leave.ts';
import { Button } from '../../parts/Button.tsx';
import { useServices } from '../../services.tsx';

/** On this phone. Without a connection it takes some seconds until the sign-in server is given up. */
export function SignOut({ kind = 'quiet' }: { kind?: 'second' | 'quiet' }) {
  const services = useServices();
  const [isBusy, setBusy] = useState(false);
  const end = async () => {
    setBusy(true);
    try {
      await leave(services);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button kind={kind} isBusy={isBusy} onTap={end}>
      Sign out
    </Button>
  );
}
