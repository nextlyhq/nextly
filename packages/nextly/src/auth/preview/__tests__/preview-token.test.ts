import { hkdfSync } from "node:crypto";

import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";

import { signAccessToken } from "../../jwt/sign";
import { verifyAccessToken } from "../../jwt/verify";
import {
  DEFAULT_PREVIEW_TTL_SECONDS,
  previewTokenCovers,
  signPreviewToken,
  verifyPreviewToken,
} from "../preview-token";
import type {
  PreviewVerifyResult,
  SignPreviewTokenOptions,
} from "../preview-token";

const TEST_SECRET = "preview-test-secret-at-least-32-characters-long!!";
const GENERATION = 1;

const SCOPE = { collection: "pages", entryId: "entry-1" };

describe("preview tokens", () => {
  it("authorizes the document it was minted for", async () => {
    const { token, expiresAt } = await signPreviewToken(SCOPE, TEST_SECRET, {
      generation: GENERATION,
      minter: "minter-1",
    });

    const result = await verifyPreviewToken(token, TEST_SECRET, {
      generation: GENERATION,
    });

    expect(result).toMatchObject({ valid: true, scope: SCOPE });
    // The reported expiry must BE the claim, not a second clock reading taken
    // after signing: a caller shows this to a user as when their link dies.
    expect(result.valid && result.expiresAt.getTime()).toBe(
      expiresAt.getTime()
    );
  });

  it("defaults to a short life rather than an open-ended one", async () => {
    const before = Date.now();
    const { expiresAt } = await signPreviewToken(SCOPE, TEST_SECRET, {
      generation: GENERATION,
      minter: "minter-1",
    });

    const lifetimeSeconds = (expiresAt.getTime() - before) / 1000;
    expect(lifetimeSeconds).toBeLessThanOrEqual(
      DEFAULT_PREVIEW_TTL_SECONDS + 2
    );
    expect(lifetimeSeconds).toBeGreaterThan(0);
  });

  describe("separation from session tokens", () => {
    it("is not accepted as a session token", async () => {
      // The failure this prevents is the serious one: a preview link is handed
      // to a reviewer who is not a user, so a token that could pass as a
      // session cookie would turn "see this page" into an account.
      const { token } = await signPreviewToken(SCOPE, TEST_SECRET, {
        generation: GENERATION,
        minter: "minter-1",
      });

      const asSession = await verifyAccessToken(token, TEST_SECRET);

      expect(asSession.valid).toBe(false);
    });

    it("does not accept a session token", async () => {
      const session = await signAccessToken(
        { sub: "user-1", email: "a@b.c", name: "A", image: null, roleIds: [] },
        TEST_SECRET
      );

      const asPreview = await verifyPreviewToken(session, TEST_SECRET, {
        generation: GENERATION,
      });

      expect(asPreview).toEqual({ valid: false, reason: "invalid" });
    });
  });

  describe("refusals", () => {
    it("refuses a token signed with a different secret", async () => {
      const { token } = await signPreviewToken(SCOPE, TEST_SECRET, {
        generation: GENERATION,
        minter: "minter-1",
      });

      const result = await verifyPreviewToken(token, `${TEST_SECRET}-other`, {
        generation: GENERATION,
      });

      expect(result).toEqual({ valid: false, reason: "invalid" });
    });

    it("refuses a tampered payload", async () => {
      const { token } = await signPreviewToken(SCOPE, TEST_SECRET, {
        generation: GENERATION,
        minter: "minter-1",
      });
      const [header, payload, signature] = token.split(".");
      const decoded = JSON.parse(
        Buffer.from(payload!, "base64url").toString("utf8")
      ) as Record<string, unknown>;
      // Repointing the token at another entry is the attack, so it is the one
      // asserted rather than a random byte flip.
      decoded.eid = "entry-2";
      const forged = [
        header,
        Buffer.from(JSON.stringify(decoded)).toString("base64url"),
        signature,
      ].join(".");

      const result = await verifyPreviewToken(forged, TEST_SECRET, {
        generation: GENERATION,
      });

      expect(result).toEqual({ valid: false, reason: "invalid" });
    });

    it("refuses an expired token, distinguishably", async () => {
      const { token } = await signPreviewToken(SCOPE, TEST_SECRET, {
        ttlSeconds: 1,
        generation: GENERATION,
        minter: "minter-1",
      });

      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date(Date.now() + 5_000));
        const result = await verifyPreviewToken(token, TEST_SECRET, {
          generation: GENERATION,
        });
        // A caller tells the holder their link has run out rather than that it
        // was never valid, so the reason has to survive.
        expect(result).toEqual({ valid: false, reason: "expired" });
      } finally {
        vi.useRealTimers();
      }
    });

    it("refuses every outstanding token once the generation moves", async () => {
      const { token } = await signPreviewToken(SCOPE, TEST_SECRET, {
        generation: GENERATION,
        minter: "minter-1",
      });

      const result = await verifyPreviewToken(token, TEST_SECRET, {
        generation: GENERATION + 1,
      });

      expect(result).toEqual({ valid: false, reason: "revoked" });
    });

    it("reports a malformed token as invalid rather than revoked", async () => {
      // The two need different answers: one is "your link was cancelled", the
      // other is "this is not a link". Order of the checks is what decides it.
      const { token } = await signPreviewToken(
        { collection: "", entryId: "" },
        TEST_SECRET,
        { generation: GENERATION + 1, minter: "minter-1" }
      );

      const result = await verifyPreviewToken(token, TEST_SECRET, {
        generation: GENERATION,
      });

      expect(result).toEqual({ valid: false, reason: "invalid" });
    });
  });

  describe("a locale that is present but unusable", () => {
    it("refuses to mint a token carrying an empty locale", async () => {
      // Verification reads an unreadable locale as ABSENT, and an absent locale
      // covers every locale — so minting one would quietly widen a
      // locale-specific link into an all-locales grant.
      // Asserted on the structured error rather than its message: the public
      // message is deliberately generic, and the field name is the part a
      // caller acts on.
      await expect(
        signPreviewToken({ ...SCOPE, locale: "" }, TEST_SECRET, {
          generation: GENERATION,
          minter: "minter-1",
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: { errors: [{ path: "locale", code: "INVALID_FORMAT" }] },
      });
    });

    it("refuses a token whose locale claim is unusable", async () => {
      // Minted around the guard, the way a token from an older writer or a
      // hand-built one would arrive.
      const forged = await new SignJWT({
        col: SCOPE.collection,
        eid: SCOPE.entryId,
        loc: "",
        gen: GENERATION,
      })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience("nextly:preview")
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(
          new Uint8Array(
            hkdfSync("sha256", TEST_SECRET, "", "nextly:preview-token:v1", 32)
          )
        );

      const result = await verifyPreviewToken(forged, TEST_SECRET, {
        generation: GENERATION,
      });

      // Widening is the one direction a scope check must never fail in, so an
      // unreadable locale is refused rather than dropped.
      expect(result).toEqual({ valid: false, reason: "invalid" });
    });
  });

  describe("what a token covers", () => {
    it("covers only its own document", async () => {
      expect(previewTokenCovers(SCOPE, SCOPE)).toBe(true);
      expect(
        previewTokenCovers(SCOPE, { collection: "pages", entryId: "entry-2" })
      ).toBe(false);
      // Same id in a different collection is a different document.
      expect(
        previewTokenCovers(SCOPE, { collection: "posts", entryId: "entry-1" })
      ).toBe(false);
    });

    it("restricts to one locale when it names one", async () => {
      const german = { ...SCOPE, locale: "de" };

      expect(previewTokenCovers(german, german)).toBe(true);
      // A reviewer sent the German draft must not read the French one.
      expect(previewTokenCovers(german, { ...SCOPE, locale: "fr" })).toBe(
        false
      );
      expect(previewTokenCovers(german, SCOPE)).toBe(false);
    });

    it("covers any locale when it names none", async () => {
      expect(previewTokenCovers(SCOPE, { ...SCOPE, locale: "de" })).toBe(true);
      expect(previewTokenCovers(SCOPE, SCOPE)).toBe(true);
    });
  });
  describe("a minter the type says is present", () => {
    // The type is not a boundary: a JavaScript caller omits the property and
    // compiles nothing, and a typed one can still pass "". Either way the `mnt`
    // claim would be dropped, verification would read the result as a token
    // minted before the claim existed, and the draft gate would skip redaction
    // — handing the recipient every field, which is the hole the claim exists
    // to close. Refused rather than defaulted: there is no safe stand-in for
    // "whose permissions is this seen through".
    const withoutMinter = (minter?: unknown): SignPreviewTokenOptions =>
      ({
        generation: GENERATION,
        ...(minter === undefined ? {} : { minter }),
      }) as unknown as SignPreviewTokenOptions;

    it("refuses to mint when the minter is omitted", async () => {
      await expect(
        signPreviewToken(SCOPE, TEST_SECRET, withoutMinter())
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: { errors: [{ path: "minter", code: "REQUIRED" }] },
      });
    });

    it("refuses to mint when the minter is empty", async () => {
      await expect(
        signPreviewToken(SCOPE, TEST_SECRET, withoutMinter(""))
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: { errors: [{ path: "minter", code: "REQUIRED" }] },
      });
    });

    it("refuses to mint when the minter is only whitespace", async () => {
      // Whitespace is not a user id, and it would satisfy any check written as
      // a truthiness test — so it is asserted rather than assumed unreachable.
      await expect(
        signPreviewToken(SCOPE, TEST_SECRET, withoutMinter("   "))
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: { errors: [{ path: "minter", code: "REQUIRED" }] },
      });
    });

    it("carries the minter through to verification when it is real", async () => {
      // The refusals above are only worth anything if a real minter still
      // survives the round trip: a guard that also dropped the claim would pass
      // every test above and leak exactly the same way.
      const { token } = await signPreviewToken(SCOPE, TEST_SECRET, {
        generation: GENERATION,
        minter: "user-42",
      });

      const result = await verifyPreviewToken(token, TEST_SECRET, {
        generation: GENERATION,
      });

      expect(result).toMatchObject({ valid: true, minter: "user-42" });
    });
  });
});

describe("a token that names a Single", () => {
  // A Single has a draft lifecycle but no entry id — it is addressed by slug
  // and there is exactly one of it. Squeezing that into `{collection, entryId}`
  // would mean inventing an id that names nothing, and `previewTokenCovers`
  // comparing two made-up values.
  it("round-trips a single scope", async () => {
    const { token } = await signPreviewToken(
      { kind: "single", single: "homepage" },
      TEST_SECRET,
      { generation: GENERATION, minter: "minter-1" }
    );

    const verified = await verifyPreviewToken(token, TEST_SECRET, {
      generation: GENERATION,
    });

    expect(verified.valid && verified.scope).toEqual({
      kind: "single",
      single: "homepage",
    });
  });

  it("round-trips a single scope restricted to one locale", async () => {
    const { token } = await signPreviewToken(
      { kind: "single", single: "homepage", locale: "fr" },
      TEST_SECRET,
      { generation: GENERATION, minter: "minter-1" }
    );

    const verified = await verifyPreviewToken(token, TEST_SECRET, {
      generation: GENERATION,
    });

    expect(verified.valid && verified.scope).toEqual({
      kind: "single",
      single: "homepage",
      locale: "fr",
    });
  });

  it("does not cover a different single", () => {
    expect(
      previewTokenCovers(
        { kind: "single", single: "homepage" },
        { kind: "single", single: "footer" }
      )
    ).toBe(false);
  });

  // The two kinds must not satisfy each other. A single named `pages` and a
  // collection named `pages` are different documents, and a comparison that
  // ignored the kind would let one link open the other.
  it("does not cover a collection entry, nor the reverse", () => {
    expect(
      previewTokenCovers(
        { kind: "single", single: "pages" },
        { collection: "pages", entryId: "pages" }
      )
    ).toBe(false);
    expect(
      previewTokenCovers(
        { collection: "pages", entryId: "pages" },
        { kind: "single", single: "pages" }
      )
    ).toBe(false);
  });

  it("refuses an empty single slug at the mint, as it does an empty locale", async () => {
    await expect(
      signPreviewToken({ kind: "single", single: "" }, TEST_SECRET, {
        generation: GENERATION,
        minter: "minter-1",
      })
    ).rejects.toThrow();
  });
});

describe("tokens minted before the scope gained a kind", () => {
  // The load-bearing compatibility case. Every outstanding link was signed
  // without a `kind` claim, and an editor who shared one last week must not
  // find it dead because the type grew a discriminant.
  it("still verifies as an entry scope", async () => {
    // Signed through the same signer, which omits `kind` for an entry scope —
    // so this is byte-identical to what the previous version produced.
    const { token } = await signPreviewToken(
      { collection: "pages", entryId: "7" },
      TEST_SECRET,
      { generation: GENERATION, minter: "minter-1" }
    );

    const verified = await verifyPreviewToken(token, TEST_SECRET, {
      generation: GENERATION,
    });

    expect(verified.valid && verified.scope).toEqual({
      collection: "pages",
      entryId: "7",
    });
  });
});

describe("recorded links", () => {
  it("are refused by a verifier that knows only links without a record", async () => {
    // A runtime from before links were recorded checks the audience and
    // nothing about rows. It must refuse a recorded link, which it cannot
    // check for revocation, rather than honour it until it expires.
    const key = new Uint8Array(
      hkdfSync("sha256", TEST_SECRET, "", "nextly:preview-token:v1", 32)
    );
    const { token: recorded } = await signPreviewToken(SCOPE, TEST_SECRET, {
      generation: GENERATION,
      minter: "minter-1",
      recorded: true,
    });
    const { token: older } = await signPreviewToken(SCOPE, TEST_SECRET, {
      generation: GENERATION,
      minter: "minter-1",
    });
    const { jwtVerify } = await import("jose");
    await expect(
      jwtVerify(recorded, key, { audience: "nextly:preview" })
    ).rejects.toThrow();
    // Positive control: the older verifier still accepts a link without a
    // record, so the refusal above is about the audience.
    await expect(
      jwtVerify(older, key, { audience: "nextly:preview" })
    ).resolves.toBeDefined();
  });

  it("names its row by the token's id when it is recorded", async () => {
    const { token, linkId, issuedAt } = await signPreviewToken(
      SCOPE,
      TEST_SECRET,
      { generation: GENERATION, minter: "minter-1", recorded: true }
    );
    const result = await verifyPreviewToken(token, TEST_SECRET, {
      generation: GENERATION,
    });
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.linkId).toBe(linkId);
    expect(linkId).toMatch(/^[0-9a-f]{32}$/);
    expect(result.issuedAt?.getTime()).toBe(issuedAt.getTime());
  });

  it("names no row for a link made before links were recorded", async () => {
    const { token } = await signPreviewToken(SCOPE, TEST_SECRET, {
      generation: GENERATION,
      minter: "minter-1",
    });
    const result = await verifyPreviewToken(token, TEST_SECRET, {
      generation: GENERATION,
    });
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.linkId).toBeUndefined();
    expect(result.issuedAt).toBeInstanceOf(Date);
  });

  it("refuses a record claim it cannot read, or one its audience contradicts", async () => {
    // Read as absent, `rec: "yes"` would make a recorded link one no
    // revoke-one can reach; a claim and an audience that disagree are not
    // what this signer makes. Signed with the real derived key, so each
    // refusal is about the claims and nothing else.
    const key = new Uint8Array(
      hkdfSync("sha256", TEST_SECRET, "", "nextly:preview-token:v1", 32)
    );
    const now = Math.floor(Date.now() / 1000);
    const build = (claims: Record<string, unknown>, audience: string) =>
      new SignJWT({
        col: SCOPE.collection,
        eid: SCOPE.entryId,
        mnt: "minter-1",
        gen: GENERATION,
        ...claims,
      })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience(audience)
        .setJti("0123456789abcdef0123456789abcdef")
        .setIssuedAt(now)
        .setExpirationTime(now + 60)
        .sign(key);
    const verify = async (token: string) =>
      verifyPreviewToken(token, TEST_SECRET, { generation: GENERATION });

    for (const [claims, audience] of [
      [{ rec: "yes" }, "nextly:preview:recorded"],
      [{ rec: 1 }, "nextly:preview"],
      [{}, "nextly:preview:recorded"],
    ] as const) {
      expect(
        await verify(await build(claims, audience)),
        `${JSON.stringify(claims)} with ${audience}`
      ).toEqual({ valid: false, reason: "invalid" });
    }
    // Positive control: a readable claim with its own audience verifies.
    expect(
      await verify(await build({ rec: 1 }, "nextly:preview:recorded"))
    ).toMatchObject({
      valid: true,
      linkId: "0123456789abcdef0123456789abcdef",
    });
  });
});

describe("a grant to include embedded drafts", () => {
  // The grant is what lets a preview draw the drafts of what the page embeds
  // (its header, footer and components). It travels SIGNED, so whoever holds
  // the link cannot add it, and only where the mint asked for it, so a link
  // made without it reads every embedded document published, as before.
  it("is carried only when the mint asks for it", async () => {
    const asked = await signPreviewToken(SCOPE, TEST_SECRET, {
      generation: GENERATION,
      minter: "minter-1",
      embeddedDrafts: true,
    });
    const plain = await signPreviewToken(SCOPE, TEST_SECRET, {
      generation: GENERATION,
      minter: "minter-1",
    });
    const verify = async (token: string) =>
      verifyPreviewToken(token, TEST_SECRET, { generation: GENERATION });

    expect(await verify(asked.token)).toMatchObject({
      valid: true,
      scope: SCOPE,
      embeddedDrafts: true,
    });
    const without = await verify(plain.token);
    expect(without.valid).toBe(true);
    expect(without).not.toHaveProperty("embeddedDrafts");
  });

  it("cannot be added to a link made without it", async () => {
    // The attack: a reviewer handed an ordinary link writes the claim in.
    const { token } = await signPreviewToken(SCOPE, TEST_SECRET, {
      generation: GENERATION,
      minter: "minter-1",
    });
    const [header, payload, signature] = token.split(".");
    const decoded = JSON.parse(
      Buffer.from(payload!, "base64url").toString("utf8")
    ) as Record<string, unknown>;
    decoded.emb = 1;
    const forged = [
      header,
      Buffer.from(JSON.stringify(decoded)).toString("base64url"),
      signature,
    ].join(".");

    expect(
      await verifyPreviewToken(forged, TEST_SECRET, {
        generation: GENERATION,
      })
    ).toEqual({ valid: false, reason: "invalid" });
  });

  it("refuses a grant claim it cannot read rather than guessing", async () => {
    // Signed with the real derived key, so the refusal is about the claim.
    const key = new Uint8Array(
      hkdfSync("sha256", TEST_SECRET, "", "nextly:preview-token:v1", 32)
    );
    const now = Math.floor(Date.now() / 1000);
    const build = (emb: unknown) =>
      new SignJWT({
        col: SCOPE.collection,
        eid: SCOPE.entryId,
        mnt: "minter-1",
        gen: GENERATION,
        emb,
      })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience("nextly:preview")
        .setIssuedAt(now)
        .setExpirationTime(now + 60)
        .sign(key);
    const verify = async (token: string) =>
      verifyPreviewToken(token, TEST_SECRET, { generation: GENERATION });

    for (const emb of [true, "1", 0, 2]) {
      expect(await verify(await build(emb)), JSON.stringify(emb)).toEqual({
        valid: false,
        reason: "invalid",
      });
    }
    // Positive control: the claim as the signer writes it verifies.
    expect(await verify(await build(1))).toMatchObject({
      valid: true,
      embeddedDrafts: true,
    });
  });

  it("is refused at the mint for a Single, whose route never honours it", async () => {
    // Asked for where nothing reads it, it would be a grant that silently
    // does nothing; refused, the caller is told.
    await expect(
      signPreviewToken({ kind: "single", single: "homepage" }, TEST_SECRET, {
        generation: GENERATION,
        minter: "minter-1",
        embeddedDrafts: true,
      })
    ).rejects.toMatchObject({
      publicData: {
        errors: [expect.objectContaining({ path: "embeddedDrafts" })],
      },
    });
  });
});

describe("the published verifier result", () => {
  it("still accepts the shape callers built before links were recorded", () => {
    // `PreviewVerifyResult` is exported, and a mock or adapter written against
    // it builds this. Compiling is the assertion.
    const before: PreviewVerifyResult = {
      valid: true,
      scope: SCOPE,
      expiresAt: new Date(),
    };
    expect(before.valid).toBe(true);
  });
});
