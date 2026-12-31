import type { BudgetLeft, JobDetail, JobEstimate } from "../../contract";
import type { AIBulkWords } from "../bulk-words";

/** The approved example's words: alt text for images. */
export const WORDS: AIBulkWords = {
  ask: "Write alt text",
  doing: "Writing alt text",
  made: "Alt text",
  one: "image",
  many: "images",
};

export const TASK = { owner: "@acme/media", name: "alt-text" };

/** A budget with $7.60 left of $20.00, or none set. */
export const left = (
  budget: BudgetLeft["budget"],
  over: Partial<BudgetLeft> = {}
): BudgetLeft => ({
  budget,
  applies: true,
  limitMicroUsd: 20_000_000,
  leftMicroUsd: 7_600_000,
  over: false,
  ...over,
});
const none = (budget: BudgetLeft["budget"]): BudgetLeft =>
  left(budget, { applies: false, limitMicroUsd: null, leftMicroUsd: null });

/** The approved example's estimate: 214 images, 38 with a saved result. */
export const estimate = (over: Partial<JobEstimate> = {}): JobEstimate => ({
  task: { ...TASK, title: "Alt text" },
  target: { collection: "media", field: "alt" },
  entries: 214,
  saved: 38,
  cannotRun: 0,
  notLooked: 0,
  toSend: 176,
  role: "vision",
  provider: "openai",
  model: "gpt-5.1-mini",
  costMicroUsd: 740_000,
  budgets: [left("site"), none("person"), none("task")],
  overBudget: null,
  confirm: "the-estimate",
  ...over,
});

/** The approved example's job, under way: 120 done, 2 failed, 92 left. */
export const job = (over: Partial<JobDetail> = {}): JobDetail => ({
  id: "job-1",
  task: TASK,
  target: { collection: "media", field: "alt" },
  state: "running",
  stopping: false,
  waitsForTurn: false,
  pause: null,
  newPrice: null,
  error: null,
  runnerStopped: false,
  noRunner: null,
  startedBy: "u1",
  startedAt: "2026-11-12T10:00:00.000Z",
  endedAt: null,
  entries: 214,
  done: 120,
  saved: 38,
  failed: 2,
  left: 92,
  failures: [
    {
      code: "AI_ANSWER_UNUSABLE",
      why: "The answer couldn't be used: it didn't match the expected shape",
      entries: 2,
      costMicroUsd: 4_000,
      unpriced: 0,
    },
  ],
  costMicroUsd: 410_000,
  waitingForReview: 120,
  unpriced: false,
  maySteer: true,
  managesSettings: false,
  startedByYou: true,
  behindPaused: false,
  ...over,
});

/** The same job at its end: 210 wait for review, 4 failed. */
export const doneJob = (over: Partial<JobDetail> = {}): JobDetail =>
  job({
    state: "done",
    done: 210,
    failed: 4,
    left: 0,
    waitingForReview: 210,
    costMicroUsd: 710_000,
    failures: [
      {
        code: "INVALID_INPUT",
        why: "The entry has no place for the result",
        entries: 3,
        costMicroUsd: 0,
        unpriced: 0,
      },
      {
        code: "AI_ANSWER_UNUSABLE",
        why: "The answer couldn't be used: it didn't match the expected shape",
        entries: 1,
        costMicroUsd: 2_000,
        unpriced: 0,
      },
    ],
    ...over,
  });
