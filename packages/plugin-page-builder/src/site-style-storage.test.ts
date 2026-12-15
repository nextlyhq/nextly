import { defineSingle, json } from "nextly/config";
import { describe, expect, it } from "vitest";

import { pageBuilder } from "./plugin";
import {
  loadSiteStyle,
  loadSiteStyleVersioned,
  readStoredSiteStyle,
  siteStyleSingle,
} from "./site-style-storage";

/** A host no site in these tests allows. */
const TRACKER = "https://tracker.example/p.png";

/** One stored class carrying a url() at the base state and breakpoint. */
const CLASSES = [
  {
    id: "c1",
    slug: "card",
    orderIndex: 0,
    styles: { base: { base: { background: { url: TRACKER } } } },
  },
];

/**
 * The `validate` the Site Style single puts in front of a classes write.
 *
 * Reached through the field list rather than by calling the checker, because
 * what is being tested is the WIRING: a checker that judges perfectly and a
 * single that never hands it the policy produce identical unit tests and a
 * site that still serves the tracker.
 */
function classesValidate(single: {
  fields: readonly { name?: string; validate?: unknown }[];
}): (value: unknown) => string | true {
  const field = single.fields.find(f => f.name === "classes");
  if (field === undefined) throw new Error("no classes field on the single");
  if (typeof field.validate !== "function") {
    throw new Error("the classes field declares no validate");
  }
  return field.validate as (value: unknown) => string | true;
}

/**
 * The operations a config declares a code-defined rule for.
 *
 * This is the shape the RBAC service reads, not a second copy of its decision:
 * it looks up `codeAccess?.[operation]` and, whenever that is anything other
 * than `undefined`, answers from it and never reaches the permission lookup.
 * So the list of declared keys IS the list of operations that would bypass a
 * permission, whatever each rule goes on to return.
 */
function declaredRules(config: { access?: unknown }): string[] {
  const { access } = config;
  if (access === null || access === undefined) return [];
  if (typeof access !== "object") return ["<access is not an object>"];
  const rules = access as Record<string, unknown>;
  return Object.keys(rules).filter(name => rules[name] !== undefined);
}

describe("the Site Style single's access", () => {
  it("finds a declared rule on a single that has one", () => {
    // The positive control. Every assertion below is an ABSENCE, and an
    // absence is only evidence once the search is known to find the thing when
    // it is there — `defineSingle` validates and rebuilds its input, so a
    // version that dropped `access` on the floor would satisfy them all
    // forever.
    const control = defineSingle({
      slug: "control-single",
      label: { singular: "Control" },
      access: { read: () => true },
      fields: [json({ name: "payload" })],
    });

    expect(declaredRules(control)).toEqual(["read"]);
  });

  it("declares a rule for update alone, so a permission decides every read", () => {
    // Update asks the role's "Edit the design system" switch on top of its
    // permission; every read is the permission's alone.
    expect(declaredRules(siteStyleSingle())).toEqual(["update"]);
  });

  it("admits an update only for a holder of the design switch", () => {
    const update = siteStyleSingle().access?.update;
    if (typeof update !== "function") throw new Error("no update rule");
    const asked = (permissions: string[]) =>
      update({ permissions } as unknown as Parameters<typeof update>[0]);
    expect(asked(["update-site-style"])).toBe(false);
    expect(
      asked(["update-site-style", "edit-page-builder-design-system"])
    ).toBe(true);
  });

  it("keeps versions, which is what widens the read action past the document", () => {
    // Why the rule above is load-bearing rather than tidy. `versions: true` is
    // what gives this slug a version list, a version, a version diff and an
    // autosave recovery point — all of which the route resolves to the SAME
    // `read` action on the same slug. A permissive read rule would hand over
    // the edit history and unpublished in-progress work along with the
    // published document, and only the published document is emitted into a
    // public page.
    expect(siteStyleSingle().versions).toBe(true);
  });
});

describe("the Site Style single in the admin's lists", () => {
  /** The Single as the plugin registers it, found by its slug. */
  function registered() {
    const single = pageBuilder().contributes?.singles?.find(
      s => s.slug === "site-style"
    );
    if (single === undefined)
      throw new Error("no site-style single registered");
    return single;
  }

  it("is hidden, so the Content menu and table do not offer its raw form", () => {
    // Its settings are edited in the builder's Design panel and Settings;
    // the Single's own form shows them as JSON text.
    expect(registered().admin?.hidden).toBe(true);
  });

  it("keeps its slug and its permission-only access, so its route and API still answer", () => {
    // Hidden only takes it out of navigation: the slug the routes and the
    // permissions are named by is unchanged, and no rule but update's is added.
    const single = registered();
    expect(single.slug).toBe("site-style");
    expect(declaredRules(single)).toEqual(["update"]);
  });
});

describe("the Site Style single's class write gate", () => {
  it("refuses a stored class whose url() the policy disallows", () => {
    const verdict = classesValidate(
      siteStyleSingle({ mayFetchUrl: () => false })
    )(CLASSES);

    expect(verdict).not.toBe(true);
    expect(String(verdict)).toContain("does not allow");
  });

  it("accepts it when the policy allows the host", () => {
    // Separates "the single threaded the policy" from "the single refuses
    // every url()", which would pass the assertion above while consulting
    // nothing.
    expect(
      classesValidate(siteStyleSingle({ mayFetchUrl: () => true }))(CLASSES)
    ).toBe(true);
  });

  it("accepts it with no policy, the behaviour a site without remotePatterns keeps", () => {
    expect(classesValidate(siteStyleSingle())(CLASSES)).toBe(true);
  });
});

describe("the policy the plugin derives from remotePatterns", () => {
  /** The Site Style single as the plugin actually registers it. */
  function registeredSingle(opts: Parameters<typeof pageBuilder>[0]) {
    const singles = pageBuilder(opts).contributes?.singles;
    if (singles === undefined || singles.length === 0) {
      throw new Error("the plugin registered no singles");
    }
    return singles[0] as {
      fields: readonly { name?: string; validate?: unknown }[];
    };
  }

  it("refuses a class url() from a host the patterns do not name", () => {
    const verdict = classesValidate(
      registeredSingle({ remotePatterns: [{ hostname: "cdn.example.com" }] })
    )(CLASSES);

    expect(verdict).not.toBe(true);
    expect(String(verdict)).toContain("does not allow");
  });

  it("accepts one from a host they do name", () => {
    // The positive control for the derivation: the same patterns, a URL inside
    // them. Without it, a predicate that refused everything would satisfy the
    // test above.
    const allowed = [
      {
        ...CLASSES[0],
        styles: {
          base: {
            base: { background: { url: "https://cdn.example.com/a.png" } },
          },
        },
      },
    ];

    expect(
      classesValidate(
        registeredSingle({ remotePatterns: [{ hostname: "cdn.example.com" }] })
      )(allowed)
    ).toBe(true);
  });

  it("asks nothing when the host configured no patterns", () => {
    expect(classesValidate(registeredSingle({}))(CLASSES)).toBe(true);
  });
});

describe("reading the stored Site Style document", () => {
  /** A reader that records what it was asked and answers one stored row. */
  function recordingReader() {
    const asked: unknown[] = [];
    return {
      asked,
      nextly: {
        findSingle: async (args: unknown) => {
          asked.push(args);
          return { id: "row-1", tokens: { tokens: [] } };
        },
      },
    };
  }

  it("reads the published render's style as the server, whatever reader it is handed", async () => {
    // Every published page compiles these sections into public CSS, so a
    // signed-out visitor's page is drawn with them: both loaders ask for the
    // server's trust in so many words, for the Single and nothing more.
    const { asked, nextly } = recordingReader();
    await loadSiteStyle({ nextly });
    await loadSiteStyleVersioned({ nextly });
    expect(asked).toEqual([
      { slug: "site-style", overrideAccess: true },
      { slug: "site-style", overrideAccess: true },
    ]);
  });

  it("reads past the Single's permission only when the caller says so", async () => {
    const { asked, nextly } = recordingReader();
    await readStoredSiteStyle({ nextly });
    await readStoredSiteStyle({ nextly, overrideAccess: true });
    expect(asked).toEqual([
      { slug: "site-style" },
      { slug: "site-style", overrideAccess: true },
    ]);
  });
});
