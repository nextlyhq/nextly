import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import {
  NextlyError,
  secret,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";

import type { OpenedValue, SealedValues } from "../keys/sealing";

/**
 * A test's stand-in for core's sealing (`ctx.security.sealed`), for a Nextly
 * whose plugin context doesn't have it yet. It keeps the same promises the
 * package relies on, so the suites can run before core's arrives, and step
 * aside once it does:
 *
 * - AES-256-GCM under a key derived from `NEXTLY_SECRET`, read at each call;
 * - a refusal naming `NEXTLY_SECRET` when there is none;
 * - bound to the path it was sealed for, so a value moved to another row
 *   fails its check;
 * - the secret that sealed a value named in its envelope, so one sealed
 *   under another secret answers `unknown-key`.
 *
 * Test code only: the package seals with core's.
 */
function keyFor(siteSecret: string): { kid: string; key: Buffer } {
  return {
    kid: createHash("sha256")
      .update(`kid:${siteSecret}`)
      .digest("hex")
      .slice(0, 16),
    key: createHash("sha256").update(`key:${siteSecret}`).digest(),
  };
}

function currentSecret(): string | undefined {
  const value = process.env["NEXTLY_SECRET"];
  return value === undefined || value === "" ? undefined : value;
}

const standIn: SealedValues = {
  seal: (plaintext, path) => {
    const siteSecret = currentSecret();
    if (siteSecret === undefined) {
      throw NextlyError.serviceUnavailable({
        publicMessage:
          "Secrets can't be saved: set NEXTLY_SECRET where the site runs.",
        logContext: { reason: "sealing-secret-missing" },
      });
    }
    const { kid, key } = keyFor(siteSecret);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(path)));
    const body = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    return `t1:${kid}:${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
  },
  open: (envelope, path): OpenedValue => {
    const siteSecret = currentSecret();
    if (siteSecret === undefined)
      return { readable: false, reason: "no-secret" };
    const match = /^t1:([0-9a-f]{16}):([^.]+)\.([^.]+)\.([^.]*)$/.exec(
      envelope
    );
    if (match === null) return { readable: false, reason: "malformed" };
    const [, kid, iv, tag, body] = match;
    if (keyFor(siteSecret).kid !== kid) {
      return { readable: false, reason: "unknown-key" };
    }
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        keyFor(siteSecret).key,
        Buffer.from(iv, "base64url")
      );
      decipher.setAAD(Buffer.from(JSON.stringify(path)));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(body, "base64url")),
        decipher.final(),
      ]).toString("utf8");
      return { readable: true, value: secret(plaintext), stale: false };
    } catch {
      return { readable: false, reason: "auth-failed" };
    }
  },
};

/** Which sealing a started plugin got: core's own, or this stand-in. */
export type SealingInUse = "core" | "stand-in";

/**
 * `plugin`, its context given the stand-in sealing before its start runs when
 * core's has none. Every request's context shares the start's `security`, so
 * the routes seal with the same one. `onStart` hears which sealing is in use
 * and the started context.
 */
export function withSealing(
  plugin: PluginDefinition,
  onStart: (ctx: PluginContext, sealing: SealingInUse) => void = () => undefined
): PluginDefinition {
  return {
    ...plugin,
    init: async (ctx: PluginContext) => {
      const security: object = ctx.security;
      const sealing: SealingInUse = "sealed" in security ? "core" : "stand-in";
      if (sealing === "stand-in") {
        Object.defineProperty(security, "sealed", {
          value: standIn,
          configurable: true,
        });
      }
      await plugin.init?.(ctx);
      onStart(ctx, sealing);
    },
  };
}
