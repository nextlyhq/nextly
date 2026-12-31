/**
 * What agents may change, counted in memory: for a suite whose door is about
 * something else. A site counts in its database (`siteAgentChangeLimit`), and
 * the suites about the limit do too.
 */
import type { LimitStore } from "../../../../limits/limit-store";
import { createMemoryLimitStore } from "../../../../limits/memory-limit-store";
import {
  createAgentChangeLimit,
  type AgentChangeLimit,
} from "../../agent-changes";

export function memoryChangeLimit(
  store: LimitStore = createMemoryLimitStore()
): AgentChangeLimit {
  return createAgentChangeLimit({
    store,
    secret: "install secret",
    singleInstance: true,
    transactions: { transactionOpenInFlow: () => false },
    clientAddress: () => null,
    clientOf: address => address,
  });
}
