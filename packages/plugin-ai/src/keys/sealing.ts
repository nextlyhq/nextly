import type {
  OpenedSealedValue,
  PluginContext,
  PluginSealedValues,
  SealedValueUnreadableReason,
} from "@nextlyhq/plugin-sdk";

import type { ResolvedProvider } from "../options";
import { providerAddress } from "../providers/catalog";

/**
 * Why a sealed key didn't open: no site secret to open it with, a value that
 * isn't a sealed envelope, one sealed under a secret the site no longer has,
 * or one that fails its check (altered, or moved from another row).
 */
export type UnreadableReason = SealedValueUnreadableReason;

/**
 * What opening a sealed key answers; it never throws for a bad envelope. The
 * opened value is a `Secret`, redacted wherever it is logged or serialised,
 * and `stale` when it was sealed under the site's previous secret, for the
 * caller to seal it again under the current one.
 */
export type OpenedValue = OpenedSealedValue;

/**
 * Core's sealing of the plugin's own values (`ctx.security.sealed`): under
 * the site's secret, refused naming `NEXTLY_SECRET` when there is none, and
 * bound to the plugin's name and a path, so a value sealed for one row opens
 * only there. Named here so the keys store, and its tests' stand-ins, are
 * written against the one shape.
 */
export type SealedValues = PluginSealedValues;

/** The sealing the plugin's context offers, read off the context at each use. */
export function sealedValuesOf(
  ctx: Pick<PluginContext, "security">
): SealedValues {
  return ctx.security.sealed;
}

/**
 * Where a provider's key is sealed: its row, and the provider it is for (its
 * id, its kind and the address it is called at). A key opens only for the
 * provider it was saved for: copied to another provider's row, or left
 * behind when the config points the same id at another kind or endpoint, it
 * doesn't open, and the settings ask for the key again.
 */
export function keyPath(provider: ResolvedProvider): readonly string[] {
  return ["ai__keys", provider.id, provider.kind, providerAddress(provider)];
}
