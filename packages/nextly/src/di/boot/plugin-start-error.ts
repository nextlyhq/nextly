/**
 * What a plugin's failed start throws: the one answer for its `init` and its
 * `setup` transformer alike, so the two never word a failure differently.
 *
 * The error that stops the start names the plugin and holds the plugin's own
 * error as its `cause`. A plugin error that carries a code of its own (a
 * `NextlyError`, or any error with a string `code`) is wrapped in core's
 * error, with core's generic public message: the plugin's code, its log
 * context and the detail go into what is logged, and the plugin's error stays
 * readable under `cause`. A plain error keeps the message a failed start has
 * always had, `Plugin "<name>" initialization failed: <message>`, thrown by
 * the caller with the plugin's error as its `cause`.
 *
 * @module di/boot/plugin-start-error
 */
import { NextlyError } from "../../errors/nextly-error";

/** The part of a plugin's start that failed, as its message names it. */
export type PluginStartStage = "initialization" | "setup transformer";

/** The `logContext.reason` each stage's failure is logged under. */
const REASON: Record<PluginStartStage, string> = {
  initialization: "plugin-init-failed",
  "setup transformer": "plugin-setup-failed",
};

/**
 * What a failed start tells the operator about the plugin's error: a
 * `NextlyError` keeps what to change in `logMessage`, behind its generic
 * public text; any other error, its message.
 */
function operatorDetailOf(error: unknown): string {
  if (NextlyError.is(error) && error.logMessage !== undefined) {
    return error.logMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The message of a plugin's failed start: `Plugin "<name>" <stage> failed:
 * <detail>`. A plain error's is the thrown error's message; a coded error's
 * is its `logMessage`, where only the log reads it.
 */
export function pluginStartMessage(
  pluginName: string,
  stage: PluginStartStage,
  error: unknown
): string {
  return `Plugin "${pluginName}" ${stage} failed: ${operatorDetailOf(error)}`;
}

/** The code a plugin's error carries, or undefined for a plain error. */
function codeOf(error: unknown): string | undefined {
  if (NextlyError.is(error)) return error.code;
  if (!(error instanceof Error)) return undefined;
  const code: unknown = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

/** The log context a plugin's error carries, when it carries one. */
function logContextOf(error: Error): Record<string, unknown> | undefined {
  const context: unknown = NextlyError.is(error)
    ? error.logContext
    : Reflect.get(error, "logContext");
  return typeof context === "object" &&
    context !== null &&
    !Array.isArray(context)
    ? (context as Record<string, unknown>)
    : undefined;
}

/**
 * The error a plugin's failed start throws when the plugin's error carries a
 * code: core's own, with its generic public message, naming the plugin in its
 * log message and log context, with the plugin's code and log context beside
 * it and the plugin's error as its `cause`. Undefined for a plain error, which
 * the caller throws as a plain error with the message it has always had
 * (`pluginStartMessage`) and the plugin's error as its `cause`.
 */
export function codedPluginStartError(
  pluginName: string,
  stage: PluginStartStage,
  error: unknown
): NextlyError | undefined {
  const pluginCode = codeOf(error);
  if (pluginCode === undefined || !(error instanceof Error)) return undefined;
  const pluginLogContext = logContextOf(error);
  return new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: "An unexpected error occurred.",
    logMessage: pluginStartMessage(pluginName, stage, error),
    logContext: {
      reason: REASON[stage],
      plugin: pluginName,
      pluginCode,
      ...(pluginLogContext !== undefined ? { pluginLogContext } : {}),
    },
    cause: error,
  });
}
