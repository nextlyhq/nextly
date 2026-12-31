/**
 * Fixtures the removal-judgement suites share: the field types that refuse
 * dropping a value they hold (`removal-guard`, and the switchable one), the
 * guard field helper, and what a write said, so a refusal reads the same in
 * every suite.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { pluginField } from "../../../config";
import type { PluginFieldValidateArgs } from "../../../plugins/contributions";
import { definePlugin } from "../../../plugins/plugin-context";

export type Doc = Record<string, unknown>;
export type Method = (this: unknown, ...args: unknown[]) => Promise<unknown>;

/**
 * A field type judging its value being dropped: a value `kept` may not be
 * taken, nor one `kept-live` by a write that publishes, and one that can't be
 * read may not either, so a removal of any of them is refused and any other
 * removal passes.
 */
export const guardPlugin = definePlugin({
  name: "@test/removal-guard",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    fieldTypes: [
      {
        type: "removal-guard",
        storage: "text",
        component: "@test/removal-guard/admin#Guard",
        validateEmpty: true,
        validate: (_value: unknown, args: PluginFieldValidateArgs) => {
          const dropped = args.dropped;
          if (dropped === undefined) return true;
          if (!dropped.readable) return "An unread guard may not be dropped";
          if (
            dropped.stored === "kept-live" &&
            (args.data as { status?: unknown } | undefined)?.status ===
              "published"
          ) {
            return "A kept guard may not be dropped";
          }
          return dropped.stored === "kept"
            ? "A kept guard may not be dropped"
            : true;
        },
      },
    ],
  },
});

export const guard = () =>
  pluginField({ name: "guard", type: "removal-guard" });

/** What a write said: `saved`, or its refusal as JSON. */
export const outcome = (write: Promise<unknown>) =>
  write.then(
    () => "saved",
    (error: unknown) => JSON.stringify(error)
  );

/** Whether the switched guard refuses a drop now; see `switchGuardPlugin`. */
export const guarding = { on: true };

/**
 * A field type judging its value being dropped, as `guardPlugin`'s does, but
 * only while `guarding.on`: so a change can be held with the guard off and
 * judged as it goes live with the guard on.
 */
export const switchGuardPlugin = definePlugin({
  name: "@test/switch-guard",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    fieldTypes: [
      {
        type: "switch-guard",
        storage: "text",
        component: "@test/switch-guard/admin#Guard",
        validateEmpty: true,
        validate: (_value: unknown, args: PluginFieldValidateArgs) =>
          guarding.on && args.dropped !== undefined
            ? "A guarded value may not be dropped"
            : true,
      },
    ],
  },
});
