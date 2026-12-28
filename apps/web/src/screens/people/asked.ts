/** How often this phone was asked about news, and until when it is left alone. */
export interface Asked {
  times: number;
  quietUntil: number;
}
export const NEVER: Asked = { times: 0, quietUntil: 0 };

const MOST = 3;
const QUIET_MS = 30 * 24 * 60 * 60_000;

export const mayAsk = ({ times, quietUntil }: Asked, now: number): boolean =>
  times < MOST && now >= quietUntil;

/** "Not now" */
export const afterNo = ({ times }: Asked, now: number): Asked => ({
  times: times + 1,
  quietUntil: now + QUIET_MS,
});
