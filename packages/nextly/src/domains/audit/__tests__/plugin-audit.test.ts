import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { looksLikeSecret } from "../../../observability/credential-shapes";
import {
  collectPrincipalKinds,
  publishPrincipalKinds,
} from "../../../plugins/principals/registry";
import { auditLog as postgresAuditLog } from "../../../schemas/audit/postgres";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import { resolvePlugins } from "../../../plugins/resolve";
import { auditKindReading } from "../kind-readings";
import { projectPluginAuditEvent } from "../plugin-audit";
import {
  collectPluginAuditKinds,
  publishedPluginAuditKindFacts,
  type PluginAuditKindDeclaration,
} from "../plugin-audit-kinds";

// One spy for every logger the code under test asks for, so a test can read
// the warnings a projection gave.
const warn = vi.hoisted(() => vi.fn());
vi.mock("../../../observability/logger", () => ({
  getNextlyLogger: () => ({ warn, error: vi.fn(), info: vi.fn() }),
}));

const SLUG = "acme-auth";

function kinds() {
  return collectPluginAuditKinds(SLUG, [
    { kind: `${SLUG}.identity-linked`, metadataKeys: ["provider", "reason"] },
    { kind: `${SLUG}.identity-unlinked` },
  ]);
}

describe("collectPluginAuditKinds", () => {
  it("keeps a kind under the plugin's own prefix", () => {
    expect(kinds().has(`${SLUG}.identity-linked`)).toBe(true);
  });

  it("REFUSES a kind core writes itself, even under the plugin's own prefix", () => {
    // A plugin whose slug is `file` would otherwise pass the prefix check with
    // `file.downloaded`, and its rows would read as core's download records.
    let caught: unknown;
    try {
      collectPluginAuditKinds("file", [{ kind: "file.downloaded" }], "file");
    } catch (err) {
      caught = err;
    }
    expect(NextlyError.is(caught)).toBe(true);
    expect((caught as NextlyError).logContext).toMatchObject({
      reason: "plugin-audit-kind-reserved",
      auditKind: "file.downloaded",
    });
    // Control: another kind under the same prefix is the plugin's.
    expect(
      collectPluginAuditKinds("file", [{ kind: "file.indexed" }]).has(
        "file.indexed"
      )
    ).toBe(true);
  });

  it("drops `values` from a kind's keys with a warning naming the plugin and the kind, and keeps the rest", () => {
    // `values` is core's own key for a safe setting's before and after, and
    // no plugin kind is on that list. A plugin that declared it before the
    // key was reserved still starts: the key is dropped, and said so.
    const declared = collectPluginAuditKinds(
      SLUG,
      [{ kind: `${SLUG}.linked`, metadataKeys: ["provider", "values"] }],
      "@acme/auth"
    );
    expect(declared.get(`${SLUG}.linked`)).toEqual(new Set(["provider"]));
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "plugin-audit-fact-reserved",
        plugin: "@acme/auth",
        auditKind: `${SLUG}.linked`,
        metadataKey: "values",
      })
    );
    // A row it writes keeps its other keys and no `values`.
    const projected = projectPluginAuditEvent(
      {
        kind: `${SLUG}.linked`,
        actorUserId: "u1",
        metadata: { provider: "google", values: "Acme → Acme Studio" },
      },
      declared,
      "@acme/auth"
    );
    expect(projected?.metadata).toEqual({ provider: "google" });
  });

  it("starts an app whose plugin declares `values`, its kind keeping its other keys", () => {
    expect(
      refusal(() =>
        start(
          auditPlugin([
            {
              kind: `${SLUG}.linked`,
              type: "security",
              label: "Account linked",
              metadataKeys: ["provider", "values"],
            },
          ])
        )
      )
    ).toBeUndefined();
    expect(publishedPluginAuditKindFacts(`${SLUG}.linked`)).toEqual([
      "provider",
    ]);
    resolvePlugins([], { coreVersion: "1.0.0" });
  });

  it("REFUSES a kind outside the prefix, naming the plugin and the kind", () => {
    // Dropping it booted the application with `ctx.audit` present and every
    // write of that kind discarded at runtime, so the operator was missing the
    // trail the manifest said would be kept and nothing said so until it was
    // needed. Refusing is what makes the declaration binding.
    let caught: unknown;
    try {
      collectPluginAuditKinds(
        SLUG,
        [{ kind: "other-plugin.thing" }],
        "@acme/auth"
      );
    } catch (err) {
      caught = err;
    }
    expect(NextlyError.is(caught)).toBe(true);
    const context = (caught as NextlyError).logContext as {
      reason?: string;
      plugin?: string;
      auditKind?: string;
    };
    expect(context.reason).toBe("plugin-audit-kind-outside-prefix");
    // Both, because a refusal naming neither leaves whoever reads it looking
    // through every manifest for the declaration that caused it.
    expect(context.plugin).toBe("@acme/auth");
    expect(context.auditKind).toBe("other-plugin.thing");
  });

  it("accepts a correctly prefixed kind", () => {
    // The control: a collector that threw on every declaration would satisfy
    // the refusal above while making any audit contribution unbootable.
    expect(() =>
      collectPluginAuditKinds(SLUG, [{ kind: `${SLUG}.thing` }])
    ).not.toThrow();
  });

  it("gives a kind with no declared keys an empty allowlist rather than an open one", () => {
    expect(kinds().get(`${SLUG}.identity-unlinked`)?.size).toBe(0);
  });
});

describe("projectPluginAuditEvent", () => {
  it("keeps a declared kind and its declared keys", () => {
    const projected = projectPluginAuditEvent(
      {
        kind: `${SLUG}.identity-linked`,
        actorUserId: "u1",
        targetUserId: "u2",
        metadata: { provider: "google", reason: "first-login" },
      },
      kinds(),
      "@acme/auth"
    );
    expect(projected).toMatchObject({
      kind: `${SLUG}.identity-linked`,
      actorUserId: "u1",
      targetUserId: "u2",
      metadata: { provider: "google", reason: "first-login" },
    });
  });

  it("drops an undeclared kind entirely", () => {
    expect(
      projectPluginAuditEvent(
        { kind: `${SLUG}.never-declared` },
        kinds(),
        "@acme/auth"
      )
    ).toBeNull();
  });

  it("drops an undeclared metadata key while keeping the row", () => {
    const projected = projectPluginAuditEvent(
      {
        kind: `${SLUG}.identity-linked`,
        metadata: { provider: "google", email: "someone@example.com" },
      },
      kinds(),
      "@acme/auth"
    );
    expect(projected?.metadata).toEqual({ provider: "google" });
  });

  it("drops a value that looks like a credential", () => {
    // A retained row is the wrong place for a token, and it is not what the
    // event is about either.
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.c2lnbmF0dXJlLXZhbHVl";
    const projected = projectPluginAuditEvent(
      { kind: `${SLUG}.identity-linked`, metadata: { reason: jwt } },
      kinds(),
      "@acme/auth"
    );
    expect(projected?.metadata).toEqual({});
  });

  it("drops a value too long to be a fact about what happened", () => {
    const projected = projectPluginAuditEvent(
      {
        kind: `${SLUG}.identity-linked`,
        metadata: { reason: "x".repeat(257) },
      },
      kinds(),
      "@acme/auth"
    );
    expect(projected?.metadata).toEqual({});
  });

  it("keeps numbers and booleans, which cannot carry a credential", () => {
    const collected = collectPluginAuditKinds(SLUG, [
      { kind: `${SLUG}.x`, metadataKeys: ["count", "ok"] },
    ]);
    const projected = projectPluginAuditEvent(
      { kind: `${SLUG}.x`, metadata: { count: 3, ok: true } },
      collected,
      "@acme/auth"
    );
    expect(projected?.metadata).toEqual({ count: 3, ok: true });
  });
});

describe("looksLikeSecret", () => {
  // Built by joining, so no credential-shaped literal sits in the source for
  // a secret scanner to report; each is the documented shape and nothing more.
  const shaped = (...parts: string[]) => parts.join("");
  /** A JWT whose header is `header`, written as JSON allows, encoded. */
  const jwtWithHeader = (header: string) =>
    shaped(
      Buffer.from(header).toString("base64url"),
      ".eyJzdWIiOiJ1MSJ9.c2lnbmF0dXJlLXZhbHVl"
    );
  it.each([
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.c2lnbmF0dXJlLXZhbHVl"],
    [jwtWithHeader('{ "alg":"HS256"}')],
    [jwtWithHeader('{\n  "alg": "none"\n}')],
    // An empty claims set (`e30`), and an unsecured JWT's empty signature.
    [shaped(Buffer.from('{"alg":"HS256"}').toString("base64url"), ".e30.c2ln")],
    [shaped(Buffer.from('{"alg":"none"}').toString("base64url"), ".e30.")],
    [shaped("xa", "pp-", "1-A0123-4567-abcdef")],
    [shaped("xw", "fp-", "1-A0123-4567-abcdef")],
    [shaped("xoxe.", "xa", "pp-", "1-abcdef")],
    [shaped("gl", "dt-", "abcdefghijklmnopqrst")],
    [shaped("gl", "agent-", "abcdefghijklmnopqrst")],
    ["whsec_abcdef123456"],
    ["whsec_YQ=="],
    [shaped("sk_", "live_", "4eC39HqLyjWDarjtT1zdp7dc")],
    [shaped("rk_", "test_", "4eC39HqLyjWDarjtT1zdp7dc")],
    [shaped("gh", "p_", "a".repeat(36))],
    [shaped("github_", "pat_", "11ABCDE")],
    [shaped("gl", "pat-", "abcdefghijklmnopqrst")],
    [shaped("xo", "xb-", "1234-5678-abcdef")],
    [shaped("AK", "IA", "ABCDEFGHIJKLMNOP")],
    [shaped("ya", "29.", "a0AfH6SMB")],
    [shaped("np", "m_", "a".repeat(36))],
    ["Bearer abc.def"],
    ["-----BEGIN PRIVATE KEY-----"],
  ])("recognises %s", value => {
    expect(looksLikeSecret(value)).toBe(true);
  });

  it.each([
    ["google"],
    ["first-login"],
    ["a.b.c"],
    [""],
    // Three long dotted parts, which a JWT has too, but no JOSE header: a
    // name, and a cursor whose first part is JSON with no `alg`.
    ["plugin-accounts.identity.unlinked"],
    ["plugin-accounts.id.x"],
    ["configuration.."],
    [
      shaped(
        Buffer.from('{"page":2}').toString("base64url"),
        ".sortedby.createdat"
      ),
    ],
    // Neighbours of the shapes above, which are ordinary words or ids.
    ["sk_other_value"],
    ["ghp"],
    ["AKIA-short"],
    ["bearer"],
    ["xoxo"],
  ])("does not flag the ordinary value %s", value => {
    // The positive control: a matcher that flagged everything would pass
    // every case above while dropping all real metadata.
    expect(looksLikeSecret(value)).toBe(false);
  });
});

describe("metadata values are held to the declared contract", () => {
  const kindsWith = (...keys: string[]) =>
    collectPluginAuditKinds(SLUG, [
      { kind: `${SLUG}.thing`, metadataKeys: keys },
    ]);

  const project = (metadata: Record<string, unknown>) =>
    projectPluginAuditEvent(
      { kind: `${SLUG}.thing`, metadata: metadata as never },
      kindsWith("payload", "note"),
      "@acme/auth"
    );

  it("DROPS an object, which the string checks never saw", () => {
    // An allowlisted key holding an object passed every runtime check, because
    // they all read strings — so a nested access token was retained without
    // meeting `looksLikeSecret` or the length bound.
    const projected = project({
      payload: { token: "eyJhbGciOi.AAAAAAAA.BBBBBBBB" },
      note: "kept",
    });

    expect(projected?.metadata).toEqual({ note: "kept" });
  });

  it("drops an array for the same reason", () => {
    expect(project({ payload: ["a", "b"], note: "kept" })?.metadata).toEqual({
      note: "kept",
    });
  });

  it("drops a non-finite number rather than storing null", () => {
    // `NaN` has no JSON form: stored, it reads back as a fact nobody recorded.
    expect(project({ payload: Number.NaN, note: "kept" })?.metadata).toEqual({
      note: "kept",
    });
  });

  it("KEEPS the three declared kinds", () => {
    // The control: dropping everything non-string would satisfy the tests
    // above while making numbers and booleans unrecordable.
    const projected = projectPluginAuditEvent(
      {
        kind: `${SLUG}.thing`,
        metadata: { s: "text", n: 42, b: true } as never,
      },
      collectPluginAuditKinds(SLUG, [
        { kind: `${SLUG}.thing`, metadataKeys: ["s", "n", "b"] },
      ]),
      "@acme/auth"
    );
    expect(projected?.metadata).toEqual({ s: "text", n: 42, b: true });
  });
});

describe("the shape of a declared kind", () => {
  it.each([
    [`${SLUG}.\nFAKE login-succeeded`],
    [`${SLUG}.Identity-Linked`],
    [`${SLUG}.`],
    [`${SLUG}..linked`],
    [`${SLUG}.linked by admin`],
  ])("REFUSES %j", kind => {
    let caught: unknown;
    try {
      collectPluginAuditKinds(SLUG, [{ kind }], "@acme/auth");
    } catch (err) {
      caught = err;
    }
    expect(NextlyError.is(caught)).toBe(true);
    expect(
      ((caught as NextlyError).logContext as { reason?: string }).reason
    ).toBe("plugin-audit-kind-invalid");
  });

  it.each([
    [`${SLUG}.identity-linked`],
    [`${SLUG}.sso.callback_failed`],
    [`${SLUG}.2fa-enrolled`],
  ])("accepts %s", kind => {
    expect(() =>
      collectPluginAuditKinds(SLUG, [{ kind }], "@acme/auth")
    ).not.toThrow();
  });
});

describe("collectPluginAuditKinds against the storage column", () => {
  /** The audit trail's own `kind` width, read from the table this test guards. */
  function kindColumnMax(): number {
    // Derived rather than restated: the refusal must track the column, so a
    // widened column loosens the check instead of silently disagreeing. The
    // column is read as a plain property — the column-collecting helper is
    // banned by the drizzle v1 legacy gate, and the columns are typed
    // properties either way.
    const length = (postgresAuditLog.kind as { length?: number }).length;
    return length ?? Number.MAX_SAFE_INTEGER;
  }

  it("REFUSES a kind longer than the kind column can hold", () => {
    // Postgres and MySQL store `kind` in a bounded varchar, and audit writes
    // are fail-safe: a too-long kind accepted here fails at the column for
    // every write, the failure becomes a log line, and the security event the
    // plugin declared it would record never exists.
    const max = kindColumnMax();
    const tooLong = `${SLUG}.${"x".repeat(max - SLUG.length)}`;
    expect(tooLong.length).toBe(max + 1);

    let caught: unknown;
    try {
      collectPluginAuditKinds(SLUG, [{ kind: tooLong }], "@acme/auth");
    } catch (err) {
      caught = err;
    }
    expect(NextlyError.is(caught)).toBe(true);
    const context = (caught as NextlyError).logContext as {
      reason?: string;
      maxLength?: number;
    };
    expect(context.reason).toBe("plugin-audit-kind-too-long");
    expect(context.maxLength).toBe(max);
  });

  it("accepts a kind of exactly the column width", () => {
    // The control: an off-by-one in the boundary check would refuse the last
    // legal kind, and a plugin using all 64 characters is legitimate.
    const max = kindColumnMax();
    const exactly = `${SLUG}.${"x".repeat(max - SLUG.length - 1)}`;
    expect(exactly.length).toBe(max);

    expect(() =>
      collectPluginAuditKinds(SLUG, [{ kind: exactly }], "@acme/auth")
    ).not.toThrow();
  });
});

describe("collectPluginAuditKinds: one kind declared once", () => {
  it("REFUSES the same kind declared twice, naming it", () => {
    // Keeping the last entry silently replaced the first one's allowlist: a
    // metadata key only the first entry declared was dropped from every row,
    // and the manifest promised a trail it did not keep.
    let caught: unknown;
    try {
      collectPluginAuditKinds(
        SLUG,
        [
          { kind: `${SLUG}.login`, metadataKeys: ["provider"] },
          { kind: `${SLUG}.login`, metadataKeys: ["subject"] },
        ],
        "@acme/auth"
      );
    } catch (err) {
      caught = err;
    }
    expect(NextlyError.is(caught)).toBe(true);
    const context = (caught as NextlyError).logContext as {
      reason?: string;
      auditKind?: string;
    };
    expect(context.reason).toBe("plugin-audit-kind-declared-twice");
    expect(context.auditKind).toBe(`${SLUG}.login`);
  });

  it("accepts the same METADATA KEY on two different kinds", () => {
    // The control: the refusal is about one kind declared twice, not about
    // shared vocabulary between a plugin's events.
    expect(() =>
      collectPluginAuditKinds(
        SLUG,
        [
          { kind: `${SLUG}.login`, metadataKeys: ["provider"] },
          { kind: `${SLUG}.logout`, metadataKeys: ["provider"] },
        ],
        "@acme/auth"
      )
    ).not.toThrow();
  });
});

describe("projectPluginAuditEvent: a plugin-defined person", () => {
  // The kind the events below name, registered as a running plugin would.
  beforeEach(() =>
    publishPrincipalKinds(
      collectPrincipalKinds([
        {
          name: "@acme/accounts",
          version: "1.0.0",
          nextly: "*",
          contributes: {
            principals: [
              { name: "account", attributes: {}, resolve: async () => null },
            ],
          },
        },
      ])
    )
  );
  afterEach(() => publishPrincipalKinds(new Map()));

  const event = (extra: Record<string, unknown>) =>
    projectPluginAuditEvent(
      { kind: `${SLUG}.identity-linked`, ...extra } as never,
      kinds(),
      "@acme/auth"
    );

  it("keeps a person's kind and id, and nothing else of them", () => {
    const projected = event({
      actorPrincipal: {
        type: "principal",
        kind: "acme-accounts:account",
        id: "acc_1",
        attributes: { email: "a@example.com" },
      },
      targetPrincipal: { kind: "acme-accounts:account", id: "acc_2" },
    });
    expect(projected?.actorPrincipal).toEqual({
      kind: "acme-accounts:account",
      id: "acc_1",
    });
    expect(projected?.targetPrincipal).toEqual({
      kind: "acme-accounts:account",
      id: "acc_2",
    });
  });

  it.each([
    ["a kind without its plugin prefix", { kind: "staff", id: "acc_1" }],
    ["an empty id", { kind: "acme-accounts:account", id: "" }],
    [
      "an id over 128 characters",
      { kind: "acme-accounts:account", id: "x".repeat(129) },
    ],
    ["a bare string", "acc_1"],
  ])("drops an event naming %s", (_label, actorPrincipal) => {
    expect(event({ actorPrincipal })).toBeNull();
  });

  it.each([
    ["actor", "actorPrincipal"],
    ["target", "targetPrincipal"],
  ])(
    "drops an event naming, as %s, a person of a kind no plugin registered",
    (_role, field) => {
      // Well formed but misspelled: no plugin declares it, so no deletion
      // report could ever reach the row, and what it keeps would outlive the
      // person. The registered spelling, kept above, is the control.
      expect(
        event({ [field]: { kind: "acme-account:account", id: "acc_1" } })
      ).toBeNull();
    }
  );

  it.each([
    [
      "actor",
      {
        actorUserId: "u1",
        actorPrincipal: { kind: "acme-accounts:account", id: "acc_1" },
      },
    ],
    [
      "target",
      {
        targetUserId: "u1",
        targetPrincipal: { kind: "acme-accounts:account", id: "acc_1" },
      },
    ],
  ])(
    "drops an event naming both a user and a person as %s",
    (_role, parties) => {
      expect(event(parties)).toBeNull();
    }
  );

  it("keeps a user as actor beside a person as target", () => {
    // The control for the refusal above: the two may name different roles.
    expect(
      event({
        actorUserId: "u1",
        targetPrincipal: { kind: "acme-accounts:account", id: "acc_1" },
      })
    ).toMatchObject({
      actorUserId: "u1",
      targetPrincipal: { kind: "acme-accounts:account", id: "acc_1" },
    });
  });
});

/** A plugin named `@acme/auth` (slug `acme-auth`) declaring these kinds. */
function auditPlugin(kinds: PluginAuditKindDeclaration[]): PluginDefinition {
  return {
    name: "@acme/auth",
    version: "1.0.0",
    nextly: "*",
    contributes: { audit: { kinds } },
  };
}

/** Start an app with `plugin`: the resolution a boot runs first. */
function start(plugin: PluginDefinition): void {
  resolvePlugins([plugin], { coreVersion: "1.0.0" });
}

/** The refusal `run` throws, or undefined when it starts. */
function refusal(run: () => unknown): NextlyError | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof NextlyError) return error;
    throw error;
  }
  return undefined;
}

describe("a plugin's kinds with their Type and label", () => {
  afterEach(() => {
    // Leave nothing published for the next test: an app with no plugins.
    resolvePlugins([], { coreVersion: "1.0.0" });
  });

  it("REFUSES to start a plugin giving its kinds a Type when one kind has none, naming that kind", () => {
    // A JavaScript plugin has no types to stop it: the start is where a kind
    // its author forgot to place is caught, before its rows land in a Type
    // nobody chose.
    const caught = refusal(() =>
      start(
        auditPlugin([
          {
            kind: `${SLUG}.identity-linked`,
            type: "security",
            label: "Identity linked",
          },
          { kind: `${SLUG}.identity-unlinked` },
        ])
      )
    );
    expect(caught).toBeDefined();
    expect(caught?.logContext).toMatchObject({
      reason: "plugin-audit-kind-type-missing",
      plugin: "@acme/auth",
      auditKind: `${SLUG}.identity-unlinked`,
    });
    expect(caught?.logMessage).toContain(`"${SLUG}.identity-unlinked"`);
  });

  it("REFUSES a kind with a Type and no label, naming it", () => {
    const caught = refusal(() =>
      start(
        auditPlugin([
          // Past the types, as a JavaScript plugin passes it.
          { kind: `${SLUG}.identity-linked`, type: "security" } as never,
        ])
      )
    );
    expect(caught?.logContext).toMatchObject({
      reason: "plugin-audit-kind-label-missing",
      auditKind: `${SLUG}.identity-linked`,
    });
  });

  it("REFUSES a Type that is not one of the six", () => {
    const caught = refusal(() =>
      start(
        auditPlugin([
          {
            kind: `${SLUG}.identity-linked`,
            type: "logins",
            label: "Identity linked",
          } as never,
        ])
      )
    );
    expect(caught?.logContext).toMatchObject({
      reason: "plugin-audit-kind-type-unknown",
      auditKind: `${SLUG}.identity-linked`,
    });
  });

  it("REFUSES a label that cannot be shown: blank, or holding a control character", () => {
    for (const label of ["   ", "Linked\nFAKE Signed in"]) {
      const caught = refusal(() =>
        start(
          auditPlugin([
            { kind: `${SLUG}.identity-linked`, type: "security", label },
          ])
        )
      );
      expect(caught?.logContext).toMatchObject({
        reason: "plugin-audit-kind-label-invalid",
      });
    }
  });

  it("starts a plugin declaring its kinds the older way, and files each under Data and system by its raw name", () => {
    expect(
      refusal(() => start(auditPlugin([{ kind: `${SLUG}.identity-linked` }])))
    ).toBeUndefined();
    expect(auditKindReading(`${SLUG}.identity-linked`)).toEqual({
      type: "data",
      label: `${SLUG}.identity-linked`,
    });
  });

  it("files a declared kind under the Type and label its plugin gave it", () => {
    // The positive control for the fallback above: without it, a reading that
    // answered Data and system for every plugin kind would pass that test.
    start(
      auditPlugin([
        {
          kind: `${SLUG}.identity-linked`,
          type: "security",
          label: " Identity linked ",
        },
      ])
    );
    expect(auditKindReading(`${SLUG}.identity-linked`)).toEqual({
      type: "security",
      label: "Identity linked",
    });
  });

  it("forgets a plugin's kinds when the app starts again without it", () => {
    start(
      auditPlugin([
        {
          kind: `${SLUG}.identity-linked`,
          type: "security",
          label: "Identity linked",
        },
      ])
    );
    resolvePlugins([], { coreVersion: "1.0.0" });
    expect(auditKindReading(`${SLUG}.identity-linked`).type).toBe("data");
  });
});

describe("projectPluginAuditEvent: a fact its kind does not declare", () => {
  beforeEach(() => warn.mockClear());

  it("is dropped with a warning naming the kind and the fact, and the row is still written", () => {
    const projected = projectPluginAuditEvent(
      {
        kind: `${SLUG}.identity-linked`,
        metadata: { provider: "google", email: "someone@example.com" },
      },
      kinds(),
      "@acme/auth"
    );
    expect(projected?.metadata).toEqual({ provider: "google" });
    expect(warn).toHaveBeenCalledWith({
      kind: "activity-fact-dropped",
      trail: "audit",
      activityKind: `${SLUG}.identity-linked`,
      reason: "undeclared",
      facts: ["email"],
    });
    // Never the value.
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      "someone@example.com"
    );
  });

  it("warns about nothing when every fact is declared", () => {
    projectPluginAuditEvent(
      { kind: `${SLUG}.identity-linked`, metadata: { provider: "google" } },
      kinds(),
      "@acme/auth"
    );
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("an older plugin's kind keeps what it kept before Types existed", () => {
  // A plugin that declares its kinds without a Type is not on the newer
  // contract and must lose nothing: the same keys kept, the same dropped.
  const older = () =>
    collectPluginAuditKinds("acme-legacy", [
      { kind: "acme-legacy.linked", metadataKeys: ["provider", "attempts"] },
      { kind: "acme-legacy.unlinked" },
    ]);

  it("keeps every key it declared, with its value", () => {
    const projected = projectPluginAuditEvent(
      {
        kind: "acme-legacy.linked",
        actorUserId: "u1",
        metadata: { provider: "google", attempts: 2 },
      },
      older(),
      "@acme/legacy"
    );
    expect(projected?.metadata).toEqual({ provider: "google", attempts: 2 });
  });

  it("keeps no key on a kind that declared none, as it never did", () => {
    const projected = projectPluginAuditEvent(
      {
        kind: "acme-legacy.unlinked",
        actorUserId: "u1",
        metadata: { provider: "google" },
      },
      older(),
      "@acme/legacy"
    );
    // The row is still written, without the key.
    expect(projected).not.toBeNull();
    expect(projected?.metadata).toEqual({});
  });
});

describe("a label alone does not opt a plugin into Types", () => {
  afterEach(() => {
    resolvePlugins([], { coreVersion: "1.0.0" });
  });
  beforeEach(() => warn.mockClear());

  it("starts a JavaScript plugin whose kind carries a stray label and no Type, ignores the label once, and files the kind by its raw name", () => {
    expect(
      refusal(() =>
        start(
          auditPlugin([
            // Past the types: a JavaScript plugin may carry it.
            { kind: `${SLUG}.identity-linked`, label: "Linked" } as never,
            { kind: `${SLUG}.identity-unlinked` },
          ])
        )
      )
    ).toBeUndefined();
    expect(auditKindReading(`${SLUG}.identity-linked`)).toEqual({
      type: "data",
      label: `${SLUG}.identity-linked`,
    });
    const ignored = warn.mock.calls.filter(
      ([payload]) =>
        (payload as { kind?: string }).kind === "plugin-audit-label-ignored"
    );
    expect(ignored).toEqual([
      [
        expect.objectContaining({
          plugin: "@acme/auth",
          auditKinds: [`${SLUG}.identity-linked`],
        }),
      ],
    ]);
  });

  it("still refuses a label-only kind once another kind gives a Type", () => {
    const caught = refusal(() =>
      start(
        auditPlugin([
          {
            kind: `${SLUG}.identity-linked`,
            type: "security",
            label: "Identity linked",
          },
          { kind: `${SLUG}.identity-unlinked`, label: "Unlinked" } as never,
        ])
      )
    );
    expect(caught?.logContext).toMatchObject({
      reason: "plugin-audit-kind-type-missing",
      auditKind: `${SLUG}.identity-unlinked`,
    });
  });
});

describe("an older plugin's undeclared facts are reported once per kind", () => {
  beforeEach(() => warn.mockClear());

  /** How many fact-drop warnings `writes` writes of one kind give. */
  function dropsAfter(writes: number, reportUndeclaredOnce: boolean): number {
    const declared = kinds();
    for (let n = 0; n < writes; n += 1) {
      projectPluginAuditEvent(
        {
          kind: `${SLUG}.identity-linked`,
          metadata: { provider: "google", email: "someone@example.com" },
        },
        declared,
        "@acme/auth",
        { reportUndeclaredOnce }
      );
    }
    return warn.mock.calls.filter(
      ([payload]) =>
        (payload as { kind?: string }).kind === "activity-fact-dropped"
    ).length;
  }

  it("warns once however many times an older plugin writes the key", () => {
    expect(dropsAfter(3, true)).toBe(1);
  });

  it("warns on every write of a plugin on the newer contract", () => {
    // The control: a projection that never warned would pass the case above.
    expect(dropsAfter(3, false)).toBe(3);
  });
});
