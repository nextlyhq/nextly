/**
 * The AI tasks plugins declare, on a started site, on postgresql. The suite is
 * `ai-tasks-boot-suite.ts`: its header says what is pinned.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { describeAITasksBoot } from "./ai-tasks-boot-suite";

describeAITasksBoot("postgresql");
