/**
 * An AI plugin kept quiet at the start while AI is turned off, on postgresql. The suite is
 * `ai-lock-at-start-suite.ts`: its header says what is pinned.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { describeAILockAtStart } from "./ai-lock-at-start-suite";

describeAILockAtStart("postgresql");
