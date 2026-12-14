import {
  NextlyError,
  type PluginContext,
  type Secret,
} from "@nextlyhq/plugin-sdk";

/**
 * Why a sealed value didn't open: no site secret to open it with, a value
 * that isn't a sealed envelope, one sealed under a secret the site no longer
 * has, or one that fails its check (altered, or moved from another row).
 */
export type UnreadableReason =
  | "no-secret"
  | "malformed"
  | "unknown-key"
  | "auth-failed";

/** What opening a sealed value answers; it never throws for a bad envelope. */
export type OpenedValue =
  | {
      readonly readable: true;
      /** The plaintext, redacted wherever it is logged or serialised. */
      readonly value: Secret<string>;
      /**
       * Sealed under the site's previous secret: the caller seals it again
       * under the current one, so the previous secret can be retired.
       */
      readonly stale: boolean;
    }
  | { readonly readable: false; readonly reason: UnreadableReason };

/**
 * Core's sealing of a plugin's own values, under the site's secret and bound
 * to the plugin's name and a path, so a value sealed for one row opens only
 * there. The one place the package seals and opens keys; everything else
 * takes it from {@link sealedValuesOf}.
 */
export interface SealedValues {
  /**
   * Seals `plaintext` under the site's current secret. Throws a NextlyError
   * naming `NEXTLY_SECRET` when the site has none.
   */
  seal(plaintext: string, path: readonly string[]): string;
  /** Opens a value `seal` gave for the same path. */
  open(envelope: string, path: readonly string[]): OpenedValue;
}

/** Whether a value is core's sealing, as far as its two calls go. */
function isSealedValues(value: unknown): value is SealedValues {
  if (typeof value !== "object" || value === null) return false;
  const calls = value as { seal?: unknown; open?: unknown };
  return typeof calls.seal === "function" && typeof calls.open === "function";
}

/** The refusal a save gets from a Nextly whose plugin context can't seal. */
function sealingMissing(): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage:
      "Keys can't be saved here with this version of Nextly. Set the key on the server instead.",
    logContext: { reason: "ai-sealing-unavailable" },
  });
}

/**
 * Stands in for core's sealing on a Nextly whose plugin context has none:
 * nothing can be sealed, so no key is ever saved, and nothing opens.
 */
const UNAVAILABLE: SealedValues = {
  seal: () => {
    throw sealingMissing();
  },
  open: () => ({ readable: false, reason: "unknown-key" }),
};

/**
 * The sealing the plugin's context offers (`ctx.security.sealed`), or, on a
 * Nextly that offers none, a stand-in that refuses to seal. Read off the
 * context at each use, so a request's context is the one that seals.
 */
export function sealedValuesOf(
  ctx: Pick<PluginContext, "security">
): SealedValues {
  const security: object = ctx.security;
  const sealed: unknown = "sealed" in security ? security.sealed : undefined;
  return isSealedValues(sealed) ? sealed : UNAVAILABLE;
}

/** Where a provider's key is sealed: its row, by provider id. */
export function keyPath(providerId: string): readonly string[] {
  return ["ai__keys", providerId];
}
