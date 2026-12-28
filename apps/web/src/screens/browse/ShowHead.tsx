'use client';
import { now } from '../../api/clock.ts';
import { ShowFacts } from '../../public/ShowFacts.tsx';
import type { Show } from './the-show.ts';

/** When and where a show is, by the clock of the API. */
export const ShowHead = ({ show }: { show: Show }) => <ShowFacts show={show} now={now()} />;
