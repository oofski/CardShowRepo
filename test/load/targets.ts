/** How many people come, and what they must get. docs/RUNBOOK.md, "Load", says where the numbers come from. */
export interface Step {
  /** What happens in a second: what people do, and once in 30 seconds each open phone asks for news. */
  actionsPerSecond: number;
  seconds: number;
  apis: number;
  workers: number;
  /** The addresses that they come from. A hall has one. */
  networks: number;
  /** In the middle a worker dies and an API stops, as in a deploy that goes wrong. */
  hasTrouble?: true;
  targets: {
    /** Of 100 answers 95 are faster, in milliseconds. */
    p95: number;
    /** The same for 99 of 100 answers of GET /listings and GET /cards (PRD section 7). */
    searchP99?: number;
    /** The part of all requests that may get a 503 and has to come again. */
    unavailable: number;
    /** Also for whoever sells, offers or writes. */
    refusesWrites?: true;
  };
}

export const STEPS = {
  /** The first show: 300 visitors and 40 sellers, and each does something every 15 seconds. That is 23, and 11 for news. */
  pilot: {
    actionsPerSecond: 34,
    seconds: 60,
    apis: 1,
    workers: 1,
    networks: 1,
    targets: { p95: 300, searchP99: 1_000, unavailable: 0 },
  },
  /** Twenty shows with 6,000 visitors, of whom a quarter looks at the same time. That is 100, and 50 for news. */
  weekend: {
    actionsPerSecond: 150,
    seconds: 60,
    apis: 2,
    workers: 2,
    networks: 20,
    targets: { p95: 500, searchP99: 1_000, unavailable: 0 },
  },
  /** More than one API can do. Whoever only looks has to come again, and nobody loses a sale. */
  overload: {
    actionsPerSecond: 225,
    seconds: 20,
    apis: 1,
    workers: 1,
    networks: 50,
    // A search waits for its turn for up to 3 seconds, and then it is refused.
    targets: { p95: 5_000, unavailable: 1 },
  },
  /**
   * For each pull request: whether everything is right with several processes, and whether something has become slow
   * beyond measure. The machines at GitHub are never equally fast, so it says nothing about milliseconds.
   */
  quick: {
    actionsPerSecond: 30,
    seconds: 20,
    apis: 2,
    workers: 2,
    networks: 1,
    hasTrouble: true,
    targets: { p95: 3_000, unavailable: 0.1, refusesWrites: true },
  },
} satisfies Record<string, Step>;
export type StepName = keyof typeof STEPS;
