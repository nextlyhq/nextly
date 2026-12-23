/**
 * Sealing a plugin's own secret values, such as a provider's API key kept in
 * one of its tables, under the site's secret.
 *
 * The cipher, keys and envelope are the plugin settings' own
 * (`domains/plugins/settings-crypto`), so a plugin never copies encryption
 * code, never reads `NEXTLY_SECRET`, and gets rotation through
 * `NEXTLY_SECRET_PREVIOUS` the way its settings do. What differs is the
 * associated data: bound to the plugin's boot name, which core supplies, and
 * to the path the plugin names, under a namespace no setting can share.
 *
 * @module plugins/security/sealed-values
 */
import {
  openPluginValue,
  sealPluginValue,
  type UnreadableReason,
} from "../../domains/plugins/settings-crypto";
import { NextlyError } from "../../errors/nextly-error";

import { Secret } from "./secret-value";

/**
 * @experimental Why a sealed value did not open: `no-secret` when the site has
 * no secret to open it with; the rest as for a plugin's secret settings —
 * `malformed` for something that is not an envelope, `unknown-key` for one
 * sealed under a secret the site no longer configures, `auth-failed` for one
 * changed, or sealed by another plugin or at another path.
 */
export type SealedValueUnreadableReason = "no-secret" | UnreadableReason;

/** @experimental What opening a sealed value answers. */
export type OpenedSealedValue =
  | {
      readable: true;
      /** The value, redacted wherever it is logged or serialised. */
      value: Secret<string>;
      /**
       * Sealed under a secret that is no longer the current one
       * (`NEXTLY_SECRET_PREVIOUS`) while the site has a current one: seal it
       * again and store the new envelope, so the old secret can be retired.
       * Re-sealing needs `NEXTLY_SECRET`, so with none set this is false.
       */
      stale: boolean;
    }
  | { readable: false; reason: SealedValueUnreadableReason };

/**
 * @experimental Sealing and opening a plugin's own secret values, on
 * `ctx.security.sealed`.
 */
export interface PluginSealedValues {
  /**
   * Seal under the site's current secret, bound to this plugin and `path`.
   * Throws a NextlyError naming NEXTLY_SECRET when the site has no secret.
   */
  seal(plaintext: string, path: readonly string[]): string;
  /**
   * Open an envelope this plugin sealed at `path`. Never throws for a bad
   * envelope: it answers why the envelope did not open.
   */
  open(envelope: string, path: readonly string[]): OpenedSealedValue;
}

/** What one plugin's sealed values are bound to and read with. */
export interface PluginSealedValuesDeps {
  /** The plugin's boot name, never one the plugin chose afterwards. */
  owner: string;
  /** `NEXTLY_SECRET`, read per call so a change applies at once. */
  current: () => string | undefined;
  /**
   * Every secret generation to open with, newest first, as the plugin
   * settings read them: the current secret, then `NEXTLY_SECRET_PREVIOUS`.
   */
  secrets: () => readonly string[];
}

/**
 * The refusal for a context built without a plugin.
 *
 * Every such context shares one owner, and an auth strategy or app hook
 * installed from a package is handed one of them, so a value one of them
 * sealed could be opened by any other. Sealed values belong to a plugin's
 * boot name; a context without one has nothing to bind them to.
 */
function noPlugin(): NextlyError {
  return NextlyError.invalidInput({
    message:
      "Sealed values belong to a plugin; this context has none. Seal values from a plugin's own context.",
    logContext: { reason: "sealed-value-no-plugin" },
  });
}

/**
 * `ctx.security.sealed` on a context built without a plugin: present, so
 * the member stays required on every context, and refusing both calls.
 */
export function createPluginlessSealedValues(): PluginSealedValues {
  return {
    seal() {
      throw noPlugin();
    },
    open() {
      throw noPlugin();
    },
  };
}

/** A path is a list of strings; anything else is a mistake in the caller. */
function assertPath(owner: string, path: unknown): void {
  if (!Array.isArray(path) || !path.every(part => typeof part === "string")) {
    // Names what is wrong, never the path, which may hold a row's own data.
    throw NextlyError.invalidInput({
      message: `Plugin "${owner}" passed a sealed value's path that is not a list of strings.`,
      logContext: { reason: "sealed-value-path-invalid", owner },
    });
  }
}

/** The helper on `ctx.security.sealed`, bound to one plugin. */
export function createPluginSealedValues(
  deps: PluginSealedValuesDeps
): PluginSealedValues {
  const { owner } = deps;
  return {
    seal(plaintext, path) {
      assertPath(owner, path);
      if (typeof plaintext !== "string") {
        throw NextlyError.invalidInput({
          message: `Plugin "${owner}" can seal only a string.`,
          logContext: { reason: "sealed-value-not-string", owner },
        });
      }
      // A lone surrogate has no UTF-8 encoding: it would be sealed as U+FFFD
      // and open as a different string than the one given.
      if (!plaintext.isWellFormed()) {
        throw NextlyError.invalidInput({
          message: `Plugin "${owner}" can seal only well-formed text; this value has an unpaired surrogate.`,
          logContext: { reason: "sealed-value-not-well-formed", owner },
        });
      }
      // Only the current secret writes. A retired one never does, even when
      // it is the only one listed, so nothing new depends on a secret that is
      // on its way out.
      const current = deps.current();
      if (!current) {
        throw NextlyError.configuration({
          logMessage: `Plugin "${owner}" cannot seal a value because NEXTLY_SECRET is not set. Set NEXTLY_SECRET (at least 32 characters) for the site.`,
          logContext: { reason: "sealed-value-no-secret", owner },
        });
      }
      return sealPluginValue(plaintext, current, owner, path);
    },
    open(envelope, path) {
      assertPath(owner, path);
      const secrets = deps.secrets();
      if (secrets.length === 0) return { readable: false, reason: "no-secret" };
      // Not a string can only be a damaged row, which is what `malformed`
      // reports; opening never throws for an envelope.
      if (typeof envelope !== "string") {
        return { readable: false, reason: "malformed" };
      }
      const opened = openPluginValue(envelope, secrets, owner, path);
      if (!opened.readable) return opened;
      return {
        readable: true,
        value: new Secret(opened.plaintext),
        // Advice to re-seal, so only when re-sealing can work: with no
        // current secret, `seal` refuses, whichever generation opened it.
        stale: opened.stale && Boolean(deps.current()),
      };
    },
  };
}
