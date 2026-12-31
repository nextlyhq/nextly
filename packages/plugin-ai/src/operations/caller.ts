import { NextlyError, type OperationAICaller } from "@nextlyhq/plugin-sdk";

/**
 * Who an operation's run acts as, as core hands it to this package's
 * operations alone. A door that names nobody runs no AI task and decides on no
 * suggestion.
 */
export function aiCallerOf(context: {
  readonly aiCaller?: OperationAICaller;
}): OperationAICaller {
  if (context.aiCaller === undefined) {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-operation-names-nobody" },
    });
  }
  return context.aiCaller;
}
