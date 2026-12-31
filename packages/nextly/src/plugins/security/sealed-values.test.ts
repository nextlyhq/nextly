/**
 * A plugin's own sealed values: they open only for the plugin that sealed
 * them, at the path they were sealed at, under a secret the site still has,
 * and never as one of the plugin's settings or the other way round.
 */
import { inspect } from "node:util";

import { describe, expect, it } from "vitest";

import {
  openSetting,
  sealSetting,
} from "../../domains/plugins/settings-crypto";
import { NextlyError } from "../../errors/nextly-error";

import {
  createPluginlessSealedValues,
  createPluginSealedValues,
} from "./sealed-values";
import { isSecret } from "./secret-value";

const CURRENT = "c".repeat(40);
const PREVIOUS = "p".repeat(40);
const PLAINTEXT = "sk-live-0123456789";
const PATH = ["ai_providers", "row-1", "apiKey"] as const;

/** The site's secrets as a test sets them, read per call by the helper. */
function site(current: string | undefined, previous: string[] = []) {
  const env = { current, previous };
  return {
    env,
    sealedFor: (owner: string) =>
      createPluginSealedValues({
        owner,
        current: () => env.current,
        secrets: () =>
          env.current === undefined
            ? env.previous
            : [env.current, ...env.previous],
      }),
  };
}

describe("sealing and opening a plugin's own value", () => {
  it("opens to the value it sealed, as current", () => {
    const sealed = site(CURRENT).sealedFor("@acme/ai");
    const envelope = sealed.seal(PLAINTEXT, PATH);
    expect(envelope).not.toContain(PLAINTEXT);
    const opened = sealed.open(envelope, PATH);
    expect(opened.readable && opened.value.reveal()).toBe(PLAINTEXT);
    expect(opened).toMatchObject({ readable: true, stale: false });
  });

  it("answers a value that redacts when logged, serialised or interpolated", () => {
    const sealed = site(CURRENT).sealedFor("@acme/ai");
    const opened = sealed.open(sealed.seal(PLAINTEXT, PATH), PATH);
    if (!opened.readable) throw new Error("expected a readable value");
    expect(isSecret(opened.value)).toBe(true);
    expect(JSON.stringify(opened)).not.toContain(PLAINTEXT);
    expect(JSON.stringify({ key: opened.value })).toBe('{"key":"[redacted]"}');
    expect(String(opened.value)).toBe("[redacted]");
    expect(`${opened.value}`).toBe("[redacted]");
    expect(inspect(opened)).not.toContain(PLAINTEXT);
    expect(inspect(opened.value)).toBe("[redacted]");
  });
});

describe("a site with no secret", () => {
  it("refuses to seal, naming NEXTLY_SECRET and never the value", () => {
    const sealed = site(undefined).sealedFor("@acme/ai");
    let thrown: unknown;
    try {
      sealed.seal(PLAINTEXT, PATH);
    } catch (error) {
      thrown = error;
    }
    expect(NextlyError.is(thrown)).toBe(true);
    const error = thrown as NextlyError;
    expect(error.logMessage).toContain("NEXTLY_SECRET");
    expect(
      `${error.message} ${error.logMessage} ${JSON.stringify(error.logContext)}`
    ).not.toContain(PLAINTEXT);
  });

  it("does not seal with a retired secret when it is the only one listed", () => {
    const sealed = site(undefined, [PREVIOUS]).sealedFor("@acme/ai");
    expect(() => sealed.seal(PLAINTEXT, PATH)).toThrow(NextlyError);
  });

  it("answers no-secret when opening", () => {
    const envelope = site(CURRENT).sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    expect(site(undefined).sealedFor("@acme/ai").open(envelope, PATH)).toEqual({
      readable: false,
      reason: "no-secret",
    });
  });
});

describe("an envelope that does not open", () => {
  it("fails authentication when changed", () => {
    const sealed = site(CURRENT).sealedFor("@acme/ai");
    const envelope = sealed.seal(PLAINTEXT, PATH);
    // Change the ciphertext's first character, keeping it valid base64url. Not the last, which
    // can hold unused bits, so that the changed text may open to the same bytes.
    const at = envelope.lastIndexOf(".") + 1;
    const tampered = `${envelope.slice(0, at)}${envelope[at] === "A" ? "B" : "A"}${envelope.slice(at + 1)}`;
    expect(sealed.open(tampered, PATH)).toEqual({
      readable: false,
      reason: "auth-failed",
    });
  });

  it("fails authentication when moved to another path", () => {
    const sealed = site(CURRENT).sealedFor("@acme/ai");
    const envelope = sealed.seal(PLAINTEXT, PATH);
    expect(sealed.open(envelope, ["ai_providers", "row-2", "apiKey"])).toEqual({
      readable: false,
      reason: "auth-failed",
    });
  });

  it("fails authentication for another plugin's envelope", () => {
    const s = site(CURRENT);
    const envelope = s.sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    expect(s.sealedFor("@evil/p").open(envelope, PATH)).toEqual({
      readable: false,
      reason: "auth-failed",
    });
  });

  it("names an unknown key when no configured secret sealed it", () => {
    const envelope = site(CURRENT).sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    expect(
      site("o".repeat(40)).sealedFor("@acme/ai").open(envelope, PATH)
    ).toEqual({ readable: false, reason: "unknown-key" });
  });

  it("is malformed when it is not an envelope, without throwing", () => {
    const sealed = site(CURRENT).sealedFor("@acme/ai");
    expect(sealed.open("not an envelope", PATH)).toEqual({
      readable: false,
      reason: "malformed",
    });
    // A damaged row may not even be a string.
    expect(sealed.open(null as unknown as string, PATH)).toEqual({
      readable: false,
      reason: "malformed",
    });
  });
});

describe("a rotated secret", () => {
  it("opens a value sealed under the previous secret, as stale", () => {
    const envelope = site(PREVIOUS).sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    const opened = site(CURRENT, [PREVIOUS])
      .sealedFor("@acme/ai")
      .open(envelope, PATH);
    expect(opened).toMatchObject({ readable: true, stale: true });
    expect(opened.readable && opened.value.reveal()).toBe(PLAINTEXT);
  });

  it("reseals under the current secret, which then opens it as current", () => {
    const s = site(PREVIOUS);
    const old = s.sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    s.env.current = CURRENT;
    s.env.previous = [PREVIOUS];
    const sealed = s.sealedFor("@acme/ai");
    const opened = sealed.open(old, PATH);
    if (!opened.readable) throw new Error("expected a readable value");
    const resealed = sealed.seal(opened.value.reveal(), PATH);
    s.env.previous = [];
    expect(sealed.open(resealed, PATH)).toMatchObject({
      readable: true,
      stale: false,
    });
    expect(sealed.open(old, PATH)).toEqual({
      readable: false,
      reason: "unknown-key",
    });
  });
});

describe("a site with only a previous secret", () => {
  // `stale` advises re-sealing, and `seal` refuses without NEXTLY_SECRET, so
  // with none set nothing is stale, whichever generation opened it.
  it("opens a value sealed under it, not as stale", () => {
    const envelope = site(PREVIOUS).sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    const opened = site(undefined, [PREVIOUS])
      .sealedFor("@acme/ai")
      .open(envelope, PATH);
    expect(opened).toMatchObject({ readable: true, stale: false });
    expect(opened.readable && opened.value.reveal()).toBe(PLAINTEXT);
  });

  it("opens a value sealed under the older of two, not as stale", () => {
    const older = "o".repeat(40);
    const envelope = site(older).sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    expect(
      site(undefined, [PREVIOUS, older])
        .sealedFor("@acme/ai")
        .open(envelope, PATH)
    ).toMatchObject({ readable: true, stale: false });
  });
});

describe("a sealed value and a setting", () => {
  // Same owner, same path, same secret: only the namespace tells them apart.
  it("a setting's envelope does not open as a sealed value", () => {
    const envelope = sealSetting(PLAINTEXT, CURRENT, "@acme/ai", [...PATH]);
    expect(site(CURRENT).sealedFor("@acme/ai").open(envelope, PATH)).toEqual({
      readable: false,
      reason: "auth-failed",
    });
  });

  it("a sealed value does not open as a setting", () => {
    const envelope = site(CURRENT).sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    expect(openSetting(envelope, [CURRENT], "@acme/ai", [...PATH])).toEqual({
      readable: false,
      reason: "auth-failed",
    });
  });

  it("no owner and path a setting could be bound to spell a sealed value's binding", () => {
    // Without the leading 0xFF these would be byte-for-byte a sealed value's
    // associated data: the namespace as the setting's owner, and the sealed
    // value's [owner, path] as the setting's path.
    const envelope = site(CURRENT).sealedFor("@acme/ai").seal(PLAINTEXT, PATH);
    const namespace = "nextly/plugin-sealed-value/v1";
    const forgedPath = ["@acme/ai", [...PATH]] as unknown as string[];
    expect(openSetting(envelope, [CURRENT], namespace, forgedPath)).toEqual({
      readable: false,
      reason: "auth-failed",
    });
    // The marker as text is U+00FF, two bytes in UTF-8, never the byte 0xFF.
    expect(
      openSetting(envelope, [CURRENT], `\u00ff${namespace}`, forgedPath)
    ).toEqual({ readable: false, reason: "auth-failed" });
  });
});

describe("owners that differ only in an unpaired surrogate", () => {
  // UTF-8 writes a lone surrogate as U+FFFD, so binding the owner as raw
  // text would give these two plugins one binding.
  it("do not open each other's values", () => {
    const s = site(CURRENT);
    const envelope = s.sealedFor("x\uD800").seal(PLAINTEXT, PATH);
    expect(s.sealedFor("x\uFFFD").open(envelope, PATH)).toEqual({
      readable: false,
      reason: "auth-failed",
    });
    expect(s.sealedFor("x\uD800").open(envelope, PATH)).toMatchObject({
      readable: true,
    });
  });
});

describe("a context built without a plugin", () => {
  it("refuses to seal and to open, naming why", () => {
    const sealed = createPluginlessSealedValues();
    for (const call of [
      () => sealed.seal(PLAINTEXT, PATH),
      () => sealed.open("v2:x", PATH),
    ]) {
      let thrown: unknown;
      try {
        call();
      } catch (error) {
        thrown = error;
      }
      expect(NextlyError.is(thrown)).toBe(true);
      expect((thrown as NextlyError).message).toContain(
        "Sealed values belong to a plugin; this context has none."
      );
    }
  });
});

describe("arguments a plugin gets wrong", () => {
  it("refuses a path that is not a list of strings, without echoing it", () => {
    const sealed = site(CURRENT).sealedFor("@acme/ai");
    const badPath = ["row", 7] as unknown as string[];
    expect(() => sealed.seal(PLAINTEXT, badPath)).toThrow(NextlyError);
    expect(() => sealed.open("v2:x", badPath)).toThrow(NextlyError);
  });

  it("refuses to seal a value that is not a string, without echoing it", () => {
    const sealed = site(CURRENT).sealedFor("@acme/ai");
    let thrown: unknown;
    try {
      sealed.seal({ key: PLAINTEXT } as unknown as string, PATH);
    } catch (error) {
      thrown = error;
    }
    expect(NextlyError.is(thrown)).toBe(true);
    expect((thrown as NextlyError).message).not.toContain(PLAINTEXT);
  });
});

describe("plaintext that is not well-formed", () => {
  it("is refused, naming nothing from the value", () => {
    const sealed = site(CURRENT).sealedFor("@acme/ai");
    const value = `${PLAINTEXT}\uD800`;
    let thrown: unknown;
    try {
      sealed.seal(value, PATH);
    } catch (error) {
      thrown = error;
    }
    expect(NextlyError.is(thrown)).toBe(true);
    const error = thrown as NextlyError;
    expect(error.message).toContain("unpaired surrogate");
    expect(
      `${error.message} ${error.logMessage ?? ""} ${JSON.stringify(error.logContext)}`
    ).not.toContain(PLAINTEXT);
  });
});
