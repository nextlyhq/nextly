/**
 * `ctx.security.sealed` through the SDK.
 *
 * What these pin: the member is required on every plugin's context, its type
 * is the SDK's `PluginSealedValues`, and what `open` answers for a readable
 * value is the SDK's own `Secret<string>`, the class `isSecret` recognises,
 * not a look-alike with a `reveal`.
 */
import { expectTypeOf } from "vitest";

import type {
  OpenedSealedValue,
  PluginContext,
  PluginSealedValues,
  SealedValueUnreadableReason,
  Secret,
} from "@nextlyhq/plugin-sdk";

expectTypeOf<
  PluginContext["security"]["sealed"]
>().toEqualTypeOf<PluginSealedValues>();

expectTypeOf<PluginSealedValues["seal"]>().toEqualTypeOf<
  (plaintext: string, path: readonly string[]) => string
>();
expectTypeOf<PluginSealedValues["open"]>().toEqualTypeOf<
  (envelope: string, path: readonly string[]) => OpenedSealedValue
>();

expectTypeOf<Extract<OpenedSealedValue, { readable: true }>>().toEqualTypeOf<{
  readable: true;
  value: Secret<string>;
  stale: boolean;
}>();
expectTypeOf<Extract<OpenedSealedValue, { readable: false }>>().toEqualTypeOf<{
  readable: false;
  reason: SealedValueUnreadableReason;
}>();

expectTypeOf<SealedValueUnreadableReason>().toEqualTypeOf<
  "no-secret" | "malformed" | "unknown-key" | "auth-failed"
>();
