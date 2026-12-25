import { describe, expect, it } from 'vitest';

import { BOOTH_STATES, boothAfter, type BoothEvent } from '../src/index.ts';

const STATES = ['none', ...BOOTH_STATES] as const;

/** What each event makes of a booth in each state. "-" = refused. */
const TABLE = `
  event          | none    | invited   | claimed   | confirmed | refused
  claimed        | claimed | -         | -         | -         | -
  accepted       | -       | confirmed | -         | -         | -
  claim_renewed  | -       | claimed   | -         | -         | -
  table_claimed  | -       | -         | claimed   | claimed   | -
  left           | -       | none      | none      | none      | -
  invited        | invited | -         | -         | -         | invited
  confirmed      | -       | -         | confirmed | confirmed | -
  refused        | -       | refused   | refused   | refused   | refused
  table_assigned | -       | invited   | claimed   | confirmed | -
  show_moved     | -       | invited   | invited   | invited   | refused
`;
const rows = TABLE.trim()
  .split('\n')
  .map((line) => line.split('|').map((cell) => cell.trim()));

describe('the states of a booth', () => {
  it('are the columns of the table', () => {
    expect(rows[0]).toEqual(['event', ...STATES]);
  });

  it.each(rows.slice(1))('%s', (event, ...expected) => {
    const after = STATES.map((state) => boothAfter(state, event as BoothEvent) ?? '-');
    expect(after).toEqual(expected);
  });

  it('never show a seller who has not said yes, whatever the show does', () => {
    const byTheShow = ['invited', 'confirmed', 'refused', 'table_assigned', 'show_moved'] as const;
    for (const state of ['none', 'invited', 'refused'] as const) {
      for (const event of byTheShow) {
        expect(['claimed', 'confirmed']).not.toContain(boothAfter(state, event));
      }
    }
  });
});
