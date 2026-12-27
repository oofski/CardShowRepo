'use client';
import { leave } from '../../leave.ts';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { useMe } from '../../person.tsx';
import { useServices } from '../../services.tsx';

export default function Account() {
  const services = useServices();
  const me = useMe();
  return (
    <Frame title="Your account" back="/cards">
      <div className="stack">
        {me && <PersonLine person={me} />}
        <Button onTap={() => leave(services)}>Sign out</Button>
      </div>
    </Frame>
  );
}
