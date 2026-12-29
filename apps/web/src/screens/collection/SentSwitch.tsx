'use client';
import { useState } from 'react';

import { Switch } from '../../parts/Choice.tsx';
import { run } from '../../run.ts';

interface SentSwitchProps {
  label: string;
  hint: string;
  /** As the API has it. */
  isOn: boolean;
  /** false: it did not work, and what was not said stays as it was. */
  onSend: (isOn: boolean) => Promise<boolean>;
}

/** A switch that counts at once, without a button to save it. It shows the tap before the API has answered. */
export function SentSwitch({ isOn, onSend, ...words }: SentSwitchProps) {
  const [tapped, setTapped] = useState<boolean>();
  if (tapped === isOn) setTapped(undefined); // the API says the same by now
  async function send(wanted: boolean) {
    setTapped(wanted);
    if (!(await onSend(wanted))) setTapped(undefined);
  }
  return <Switch {...words} isOn={tapped ?? isOn} onChange={(wanted) => run(() => send(wanted))} />;
}
