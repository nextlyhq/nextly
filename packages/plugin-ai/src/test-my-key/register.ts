import type { FolderRegister } from "../plugin-builder";

import { keyTestRoutes } from "./route";
import { startKeyTest } from "./started";

/**
 * Test my key: each configured provider's key and each role's model checked
 * with the smallest request that proves it, in plain words. Adds the AI
 * settings' `POST /test` route; at start, keeps the key store the test reads
 * where each key comes from. Core's `nextly.ai.test()` reaches the same test
 * through the package's "ai" service.
 */
export const registerTestMyKey: FolderRegister = (builder, runtime) => {
  builder.contribute({ routes: keyTestRoutes(runtime) });
  builder.onInit(ctx => {
    startKeyTest(runtime, ctx);
  });
};
