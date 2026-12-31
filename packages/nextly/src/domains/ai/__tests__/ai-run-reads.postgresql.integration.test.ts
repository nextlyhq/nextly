/**
 * What an AI run reads, as its caller, on PostgreSQL. The suite is
 * `ai-run-reads-suite.ts`: its header says what is pinned.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { describeAIRunReads } from "./ai-run-reads-suite";

describeAIRunReads("postgresql");
