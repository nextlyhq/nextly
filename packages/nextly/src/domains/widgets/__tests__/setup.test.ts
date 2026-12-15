/**
 * The setup steps, each rule asked directly with a probe and services the
 * case controls: which steps are offered, to whom, in what order and what each
 * says, the reader's skips, and when the whole answer is not known.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mayPerform, services } = vi.hoisted(() => ({
  mayPerform: vi.fn(),
  services: {
    singleRegistryService: { getSingleBySlug: vi.fn() },
    adapter: { selectOne: vi.fn(), select: vi.fn() },
    activityLogService: { singlesWithRecordedSaves: vi.fn() },
    metaService: { get: vi.fn() },
    config: { plugins: [] as Array<Record<string, unknown>> },
  },
}));
vi.mock("../../../auth/access/route-gate-adapters", () => ({
  callerMayPerform: (
    _scope: unknown,
    action: string,
    resource: string
  ): Promise<boolean> => mayPerform(action, resource) as Promise<boolean>,
}));
// The site's languages, as the registered configuration answers them: none unless a case says.
const { localization } = vi.hoisted(() => ({
  localization: vi.fn<() => unknown>(),
}));
vi.mock("../../i18n/configured-locales", async importOriginal => ({
  ...(await importOriginal<typeof import("../../i18n/configured-locales")>()),
  appLocalization: () => localization(),
}));
vi.mock("../../../di", () => ({
  getService: (name: keyof typeof services) => services[name],
}));
// Whether the schema builder is on: production turns it off unless the host
// says otherwise.
const builder = vi.hoisted(() => ({ enabled: true }));
vi.mock("../../../shared/builder-access", () => ({
  isBuilderEnabled: () => builder.enabled,
}));
// Which Singles have a published source: the fallback reads only those tables.
const { published } = vi.hoisted(() => ({ published: new Set<string>() }));
vi.mock("../reader-content", async importOriginal => {
  const actual = await importOriginal<typeof import("../reader-content")>();
  return {
    ...actual,
    queryableSlugs: (_kind: string, readable: readonly string[]) =>
      readable.filter(slug => published.has(slug)),
  };
});

// Whether a provider is on and a test send from it was accepted, as the email domain's own
// records answer it: not unless a case says.
const { testSendAccepted } = vi.hoisted(() => ({
  testSendAccepted: vi.fn<() => Promise<boolean>>(),
}));
vi.mock("../../email/delivery-record", async importOriginal => ({
  ...(await importOriginal<typeof import("../../email/delivery-record")>()),
  providerTestAccepted: () => testSendAccepted(),
}));
// The site's plugins, as the booted instance registered them: none unless a case says.
const configured = services.config;
// Whether the reader holds super-admin: the email and storage steps are only theirs to finish.
const { superAdmin } = vi.hoisted(() => ({
  superAdmin: vi.fn<(userId: string) => Promise<boolean>>(),
}));
vi.mock("../../../services/lib/permissions", () => ({
  isSuperAdminOrRefuse: (userId: string) => superAdmin(userId),
  // Read when the module loads, not called: the setup reader reaches the
  // Direct API, whose AI namespace loads the plugin service options, and those
  // keep this resolver as their default. No setup step reads roles through
  // it, so a call here is a path these cases do not expect.
  listRoleSlugsForUserOrRefuse: () =>
    Promise.reject(new Error("the setup reader reads no role slugs")),
}));
// The storage images go to: the project's folder unless a case says.
const { storage } = vi.hoisted(() => ({
  storage: {
    type: "local",
    name: undefined as string | undefined,
    prefix: undefined as string | undefined,
  },
}));
vi.mock("../../../storage/storage", () => ({
  getMediaStorage: () => ({
    getAdapterForCollection: () => ({
      getType: () => storage.type,
      getInfo: () =>
        storage.name === undefined
          ? undefined
          : { type: storage.type, name: storage.name },
      getPublicUrl: (path: string) => `https://media.example.com/${path}`,
    }),
    getCollectionConfig: () =>
      storage.prefix === undefined ? undefined : { prefix: storage.prefix },
  }),
}));

import { currentRuleLanguage } from "../../../auth/access/rule-language";
import {
  mediaUploadRoute,
  STORAGE_CHECK_KEY,
  storagePlace,
} from "../../../storage/setup-check";
import { getMediaStorage } from "../../../storage/storage";
import type { ConditionProbe } from "../condition-probe";
import type { ContentAnswer } from "../reader-content";
import {
  answeredWithin,
  setupSteps,
  storageStepOf,
  withSkips,
  writtenSinceCreated,
} from "../setup";
import {
  type SampleRun,
  SETUP_SKIPPABLE_KINDS,
  SETUP_STEP_KINDS,
  type SetupAnswer,
  type SetupStep,
  type SkippableSetupStepKind,
} from "../setup-steps";

/** A reader's skips, as stored ones are read: only skippable kinds are ever named. */
const skips = (...kinds: SkippableSetupStepKind[]) => new Set(kinds);

interface World {
  collections?: { slugs: string[]; reachable: boolean };
  singles?: { slugs: string[]; reachable: boolean };
  content?: ContentAnswer;
  createCollection?: boolean;
  /** The first collection the reader may create an entry in. */
  firstCreatable?: string;
  /**
   * Whether sample content was loaded or declined; "fails" when that cannot
   * be read, which leaves setup not known. Out of the way unless a case names it.
   */
  sample?: boolean | "fails";
  /** A load the site started and nobody has seen through, while nobody answered. */
  run?: SampleRun;
}

function probeOf(world: World): ConditionProbe {
  const collections = world.collections ?? { slugs: [], reachable: true };
  const singles = world.singles ?? { slugs: [], reachable: true };
  return {
    caller: { user: { id: "u1", roles: ["admin"] } },
    readableSlugs: async () => collections.slugs,
    readableSingles: async () => singles.slugs,
    collectionsRead: async () => collections,
    singlesRead: async () => singles,
    hasContent: async () => world.content ?? false,
    mayCreateEntry: async () => world.firstCreatable !== undefined,
    mayCreateCollection: async () => world.createCollection ?? false,
    mayCreateOnDashboard: async () => false,
    mayReadReleases: async () => false,
    releasesExist: async () => false,
    firstCreatableCollection: async () => world.firstCreatable,
    sampleAnswered: async () => {
      const sample = world.sample ?? true;
      if (sample === "fails") throw new Error("meta down");
      return sample;
    },
    sampleContent: async () => {
      const sample = world.sample ?? true;
      if (sample === "fails") throw new Error("meta down");
      if (sample) return { answer: "loaded" };
      return world.run === undefined ? {} : { run: world.run };
    },
    setup: () => {
      throw new Error("not under test");
    },
  };
}

const at = (iso: string) => new Date(iso);

beforeEach(() => {
  vi.clearAllMocks();
  localization.mockReturnValue(undefined);
  builder.enabled = true;
  published.clear();
  mayPerform.mockResolvedValue(false);
  services.activityLogService.singlesWithRecordedSaves.mockResolvedValue(
    new Set()
  );
  services.adapter.select.mockResolvedValue([{ id: "u1" }]);
  services.metaService.get.mockResolvedValue(null);
  testSendAccepted.mockResolvedValue(false);
  configured.plugins = [];
  storage.type = "local";
  storage.name = undefined;
  storage.prefix = undefined;
  superAdmin.mockResolvedValue(true);
  vi.unstubAllEnvs();
  vi.stubEnv("VERCEL", "");
});

/** The steps by kind, for one world, and the whole answer. */
async function stepsFor(world: World) {
  const answer = await setupSteps(probeOf(world));
  return {
    answer,
    byKind: answer.known
      ? (Object.fromEntries(answer.steps.map(step => [step.kind, step])) as {
          [K in SetupStep["kind"]]?: Extract<SetupStep, { kind: K }>;
        })
      : {},
  };
}

describe("the vocabulary", () => {
  it("names the six first steps, then the content steps, and every kind but the account as skippable", () => {
    expect(SETUP_STEP_KINDS).toEqual([
      "account",
      "email",
      "storage",
      "sample",
      "style",
      "invite",
      "collection",
      "entry",
      "singles",
    ]);
    expect(SETUP_SKIPPABLE_KINDS).toEqual(
      SETUP_STEP_KINDS.filter(kind => kind !== "account")
    );
  });
});

describe("starting with sample content", () => {
  it("is open while nobody answered and the site holds no entry, and done once anyone loaded or declined it", async () => {
    expect(
      (await stepsFor({ sample: false, content: false })).byKind.sample?.status
    ).toBe("open");
    // Done whatever the site holds since: one person's answer settles it.
    expect(
      (await stepsFor({ sample: true, content: true })).byKind.sample?.status
    ).toBe("done");
  });

  it("is not offered once the site has an entry and nobody answered", async () => {
    const { answer, byKind } = await stepsFor({ sample: false, content: true });
    expect(answer.known).toBe(true);
    expect(byKind).not.toHaveProperty("sample");
  });

  it("makes the whole answer not known when the site's answer cannot be read, even with every other step done", async () => {
    // Every other step done: dropped instead, the sample step would let setup read as finished
    // and the card retire for good over an outage.
    const done = {
      content: true,
      collections: { slugs: ["posts"], reachable: true },
    };
    // The must-differ half: with the answer read, the same site is known and finished.
    testSendAccepted.mockResolvedValue(true);
    const read = await stepsFor({ sample: true, ...done });
    expect(read.answer.known && read.answer.done === read.answer.total).toBe(
      true
    );
    expect((await stepsFor({ sample: "fails", ...done })).answer).toEqual({
      known: false,
    });
  });

  it("offers no load where the site's answer cannot be read and the site holds no entry, and keeps the step open", async () => {
    // Open, so setup cannot finish over the outage; with nothing to offer, so the card shows
    // "Add your first entry" and no load.
    const { answer, byKind } = await stepsFor({
      sample: "fails",
      content: false,
    });
    expect(answer.known).toBe(true);
    expect(byKind.sample).toEqual({
      kind: "sample",
      status: "open",
      unreadable: true,
    });
    // The must-differ half: read, the same site is offered the load.
    expect(
      (await stepsFor({ sample: false, content: false })).byKind.sample
    ).toEqual({ kind: "sample", status: "open" });
  });

  it.each<[string, SampleRun]>([
    ["unfinished", { state: "unfinished", startedAt: "2026-01-01T00:00:00Z" }],
    [
      "failed",
      {
        state: "failed",
        startedAt: "2026-01-01T00:00:00Z",
        failure: "post: boom",
      },
    ],
    [
      "unrecorded",
      { state: "unrecorded", startedAt: "2026-01-01T00:00:00Z", run: "r1" },
    ],
  ])(
    "keeps a %s load open with its run, though the site now holds entries",
    async (_name, run) => {
      // A load creates entries as it runs: read as an offer, the step would be dropped mid-run
      // and setup could finish over it.
      const { byKind } = await stepsFor({ sample: false, content: true, run });
      expect(byKind.sample).toEqual({ kind: "sample", status: "open", run });
    }
  );
});

describe("creating a collection", () => {
  it("is done once the reader can read a collection", async () => {
    expect(
      (await stepsFor({ collections: { slugs: ["posts"], reachable: true } }))
        .byKind.collection?.status
    ).toBe("done");
  });

  it("is offered as open with none only to a reader who could create one", async () => {
    expect(
      (await stepsFor({ createCollection: true })).byKind.collection?.status
    ).toBe("open");
    // The must-differ half: the same install, a reader who could not.
    expect(
      (await stepsFor({ createCollection: false })).byKind
    ).not.toHaveProperty("collection");
  });

  it("is not offered where the schema builder is off, to any reader", async () => {
    // 🔴 Its action is the builder, which production keeps off: a reader who
    // may create collections would get a step every route refuses.
    builder.enabled = false;
    const { answer, byKind } = await stepsFor({ createCollection: true });
    expect(answer.known).toBe(true);
    expect(byKind).not.toHaveProperty("collection");
  });

  it("makes the answer not known, never a step open, when the collections could not be listed", async () => {
    const { answer } = await stepsFor({
      collections: { slugs: [], reachable: false },
      createCollection: true,
    });
    expect(answer).toEqual({ known: false });
  });
});

describe("adding a first entry", () => {
  it("is done once the reader can see an entry", async () => {
    expect((await stepsFor({ content: true })).byKind.entry).toEqual({
      kind: "entry",
      status: "done",
    });
  });

  it("is open naming the first collection the reader may create in, so it opens a new entry there", async () => {
    expect(
      (await stepsFor({ content: false, firstCreatable: "posts" })).byKind.entry
    ).toEqual({ kind: "entry", status: "open", collection: "posts" });
  });

  it("is not offered to a reader who may create in no collection", async () => {
    expect((await stepsFor({ content: false })).byKind).not.toHaveProperty(
      "entry"
    );
  });

  it("makes the answer not known when the content check could not answer", async () => {
    expect(
      (await stepsFor({ content: "unknown", firstCreatable: "posts" })).answer
    ).toEqual({ known: false });
  });
});

describe("filling in the Singles", () => {
  const singles = {
    slugs: ["home", "about", "footer", "contact", "legal"],
    reachable: true,
  };
  const unchanged = {
    created_at: at("2026-01-01T00:00:00Z"),
    updated_at: at("2026-01-01T00:00:00Z"),
  };

  beforeEach(() => {
    mayPerform.mockImplementation(
      async (action: string, resource: string) =>
        action === "update" && resource !== "footer"
    );
    for (const slug of singles.slugs) published.add(slug);
    services.singleRegistryService.getSingleBySlug.mockImplementation(
      async (slug: string) => ({ slug, tableName: `single_${slug}` })
    );
    services.adapter.selectOne.mockResolvedValue(unchanged);
  });

  it("offers a localized Single as its editor's save is judged: in the default language alone", async () => {
    localization.mockReturnValue({
      defaultLocale: "en",
      fallback: false,
      locales: [
        { code: "en", label: "English", rtl: false, fallbackLocale: [] },
        { code: "fr", label: "French", rtl: false, fallbackLocale: [] },
      ],
    });
    // An update rule that allows this reader the default language only, as the save of
    // `/admin/singles/<slug>`, which names no language, is judged. Told every language (what a
    // rule is told outside a write's own language), it refuses.
    mayPerform.mockImplementation(async (action: string) => {
      const { locale, locales } = currentRuleLanguage();
      return action === "update" && locale === "en" && locales.length === 1;
    });
    const { byKind } = await stepsFor({
      singles: { slugs: ["home"], reachable: true },
    });
    expect(byKind.singles?.singles.map(single => single.slug)).toEqual([
      "home",
    ]);
  });

  it("is ONE step for every Single the reader may update, in registry order", async () => {
    const { answer, byKind } = await stepsFor({ singles });
    // Sample content answered by the site, and the Singles the last step, after the first six.
    expect(answer.known && answer.steps.map(step => step.kind)).toEqual([
      "account",
      "email",
      "sample",
      "style",
      "singles",
    ]);
    expect(byKind.singles?.singles.map(single => single.slug)).toEqual([
      "home",
      "about",
      "contact",
      "legal",
    ]);
    expect(byKind.singles?.status).toBe("open");
  });

  it("marks a Single the trail recorded a save of, asking the trail once for all of them", async () => {
    services.activityLogService.singlesWithRecordedSaves.mockResolvedValue(
      new Set(["home"])
    );
    const { byKind } = await stepsFor({ singles });
    expect(byKind.singles?.singles.slice(0, 2)).toEqual([
      { slug: "home", filledIn: true },
      { slug: "about", filledIn: false },
    ]);
    expect(
      services.activityLogService.singlesWithRecordedSaves
    ).toHaveBeenCalledTimes(1);
    expect(
      services.activityLogService.singlesWithRecordedSaves
    ).toHaveBeenCalledWith(["home", "about", "contact", "legal"]);
    // The fallback read only the Singles the trail had no record of.
    expect(services.adapter.selectOne).not.toHaveBeenCalledWith(
      "single_home",
      expect.anything()
    );
  });

  it("marks a Single saved before the trail recorded saves from its stored instants", async () => {
    services.adapter.selectOne.mockImplementation(async (table: string) =>
      table === "single_about"
        ? {
            created_at: at("2026-01-01T00:00:00Z"),
            updated_at: at("2026-01-02T00:00:00Z"),
          }
        : unchanged
    );
    const { byKind } = await stepsFor({ singles });
    expect(
      byKind.singles?.singles.find(single => single.slug === "about")
    ).toEqual({ slug: "about", filledIn: true });
  });

  it("is done once every one of them is saved", async () => {
    services.activityLogService.singlesWithRecordedSaves.mockResolvedValue(
      new Set(["home", "about", "contact", "legal"])
    );
    const { byKind } = await stepsFor({ singles });
    expect(byKind.singles?.status).toBe("done");
  });

  it("makes the answer not known for a Single whose table is not known to match, or whose read failed", async () => {
    published.delete("home");
    expect((await stepsFor({ singles })).answer).toEqual({ known: false });
    published.add("home");
    services.adapter.selectOne.mockRejectedValue(new Error("no such table"));
    expect((await stepsFor({ singles })).answer).toEqual({ known: false });
  });

  it("makes the answer not known when the trail could not be asked", async () => {
    services.activityLogService.singlesWithRecordedSaves.mockRejectedValue(
      new Error("down")
    );
    expect((await stepsFor({ singles })).answer).toEqual({ known: false });
  });

  it("makes the answer not known when whether the reader may update one is not known", async () => {
    mayPerform.mockImplementation(async (action: string, resource: string) => {
      if (resource === "about") throw new Error("permission read failed");
      return action === "update";
    });
    expect((await stepsFor({ singles })).answer).toEqual({ known: false });
  });

  it("is not offered when the reader may update no Single", async () => {
    mayPerform.mockResolvedValue(false);
    const { answer, byKind } = await stepsFor({ singles });
    expect(answer.known).toBe(true);
    expect(byKind).not.toHaveProperty("singles");
  });

  it("makes the whole answer not known when the Singles could not be listed", async () => {
    expect(
      (await stepsFor({ singles: { slugs: [], reachable: false } })).answer
    ).toEqual({ known: false });
  });

  it("never counts a filled-in Single as content", async () => {
    services.activityLogService.singlesWithRecordedSaves.mockResolvedValue(
      new Set(singles.slugs)
    );
    const { byKind } = await stepsFor({
      singles,
      content: false,
      firstCreatable: "posts",
    });
    expect(byKind.entry?.status).toBe("open");
  });
});

describe("inviting a teammate", () => {
  it("is offered only to someone who may both create and read users", async () => {
    mayPerform.mockImplementation(
      async (action: string, resource: string) =>
        resource === "users" && action === "create"
    );
    expect((await stepsFor({})).byKind).not.toHaveProperty("invite");

    mayPerform.mockImplementation(
      async (_: string, resource: string) => resource === "users"
    );
    expect((await stepsFor({})).byKind.invite?.status).toBe("open");
  });

  it("is done once there is a second account, which a pending invitation is", async () => {
    mayPerform.mockImplementation(
      async (_: string, resource: string) => resource === "users"
    );
    services.adapter.select.mockResolvedValue([{ id: "u1" }, { id: "u2" }]);
    expect((await stepsFor({})).byKind.invite?.status).toBe("done");
  });
});

describe("the admin account", () => {
  it("is always done: whoever reads the card has made it", async () => {
    expect((await stepsFor({})).byKind.account).toEqual({
      kind: "account",
      status: "done",
    });
  });
});

describe("setting up email", () => {
  it("is open until a provider is on and a test send from it was accepted, then done", async () => {
    expect((await stepsFor({})).byKind.email?.status).toBe("open");
    testSendAccepted.mockResolvedValue(true);
    expect((await stepsFor({})).byKind.email?.status).toBe("done");
  });

  it("names the reason each installed plugin that sends email gives, and nothing for one that does not", async () => {
    configured.plugins = [
      { name: "a-plugin" },
      { name: "forms", sendsEmail: { reason: "your forms need it" } },
    ];
    expect((await stepsFor({})).byKind.email).toEqual({
      kind: "email",
      status: "open",
      neededBy: ["your forms need it"],
    });
    // The must-differ half: no plugin says it sends email, so no reason is given.
    configured.plugins = [{ name: "a-plugin" }];
    expect((await stepsFor({})).byKind.email).toEqual({
      kind: "email",
      status: "open",
    });
  });

  it("ignores a reason that is not text, as a plugin written in JavaScript may give, rather than failing the card", async () => {
    configured.plugins = [
      { name: "odd", sendsEmail: { reason: 42 } },
      { name: "forms", sendsEmail: { reason: "your forms need it" } },
    ];
    const { answer, byKind } = await stepsFor({});
    expect(answer.known).toBe(true);
    expect(byKind.email).toEqual({
      kind: "email",
      status: "open",
      neededBy: ["your forms need it"],
    });
  });

  it("leaves out a plugin that is turned off, says each reason once, and keeps a reason short", async () => {
    configured.plugins = [
      { name: "off", enabled: false, sendsEmail: { reason: "off needs it" } },
      { name: "forms", sendsEmail: { reason: "your forms need it" } },
      { name: "forms-2", sendsEmail: { reason: " your forms need it " } },
      { name: "long", sendsEmail: { reason: "x".repeat(200) } },
    ];
    const reasons = (await stepsFor({})).byKind.email?.neededBy ?? [];
    expect(reasons[0]).toBe("your forms need it");
    expect(reasons).toHaveLength(2);
    expect(reasons[1]).toHaveLength(80);
    expect(reasons[1]?.endsWith("…")).toBe(true);
  });

  it("is offered only to a super-admin, who alone can finish or skip it", async () => {
    storage.type = "s3";
    superAdmin.mockResolvedValue(false);
    const { answer, byKind } = await stepsFor({});
    expect(answer.known).toBe(true);
    expect(byKind).not.toHaveProperty("email");
    expect(byKind).not.toHaveProperty("storage");
    // The must-differ half: the same site, read by a super-admin.
    superAdmin.mockResolvedValue(true);
    const owner = (await stepsFor({})).byKind;
    expect(owner).toHaveProperty("email");
    expect(owner).toHaveProperty("storage");
  });

  it("makes the whole answer not known when whether the reader is a super-admin could not be read", async () => {
    // Never the two steps left out on a guess: the card says it could not check setup.
    superAdmin.mockRejectedValue(new Error("roles unreadable"));
    expect((await stepsFor({})).answer).toEqual({ known: false });
  });

  it("is offered to no API key, whoever made it", async () => {
    storage.type = "s3";
    const answer = await setupSteps({
      ...probeOf({}),
      caller: {
        user: { id: "u1", roles: ["admin"] },
        authenticatedScope: { actorType: "apiKey", permissions: [] },
      },
    } as ConditionProbe);
    const kinds = answer.known ? answer.steps.map(step => step.kind) : [];
    expect(kinds).not.toContain("email");
    expect(kinds).not.toContain("storage");
  });

  it("makes the whole answer not known when the email records could not be read", async () => {
    testSendAccepted.mockRejectedValue(new Error("db down"));
    expect((await stepsFor({})).answer).toEqual({ known: false });
  });
});

describe("checking image storage", () => {
  it.each<[string, string, boolean, ReturnType<typeof storageStepOf>]>([
    ["the project's folder, off Vercel", "local", false, undefined],
    [
      "the project's folder, on Vercel",
      "local",
      true,
      {
        kind: "storage",
        status: "open",
        storage: "the project folder",
        lostOnDeploy: true,
      },
    ],
    [
      "Vercel Blob",
      "vercel-blob",
      false,
      { kind: "storage", status: "open", storage: "Vercel Blob" },
    ],
    [
      "Vercel Blob, on Vercel",
      "vercel-blob",
      true,
      { kind: "storage", status: "open", storage: "Vercel Blob" },
    ],
    ["S3", "s3", false, { kind: "storage", status: "open", storage: "S3" }],
  ])("for %s is %o", (_name, type, onVercel, expected) => {
    expect(storageStepOf({ type, onVercel, checked: undefined })).toEqual(
      expected
    );
  });

  it("names a plugin's own storage by the name it gives, and offers its check", () => {
    expect(
      storageStepOf({
        type: "r2-direct",
        name: "Cloudflare R2",
        onVercel: false,
        checked: undefined,
      })
    ).toEqual({ kind: "storage", status: "open", storage: "Cloudflare R2" });
  });

  it("is done once a check through the storage in use succeeded, and open again once the storage changed", () => {
    const here = { type: "s3", place: "a1", onVercel: false };
    expect(
      storageStepOf({ ...here, checked: { storage: "s3", place: "a1" } })
        ?.status
    ).toBe("done");
    expect(
      storageStepOf({ ...here, checked: { storage: "vercel-blob" } })?.status
    ).toBe("open");
  });

  it("is open again once the storage points elsewhere, though of the same type", () => {
    // Another bucket or endpoint: a storage nobody has checked.
    expect(
      storageStepOf({
        type: "s3",
        place: "b2",
        onVercel: false,
        checked: { storage: "s3", place: "a1" },
      })?.status
    ).toBe("open");
  });

  it("is never done for the project's folder on Vercel, which no check can fix", () => {
    expect(
      storageStepOf({
        type: "local",
        onVercel: true,
        checked: { storage: "local" },
      })?.status
    ).toBe("open");
  });

  it("reads the storage in use, the host's own variable and the last success", async () => {
    storage.type = "vercel-blob";
    // A success as the check route records it: the storage, and where it points.
    const { adapter, folder } = mediaUploadRoute(getMediaStorage());
    const record = {
      ...storagePlace(adapter, folder),
      at: "2026-11-30T00:00:00.000Z",
    };
    expect(record.storage).toBe("vercel-blob");
    services.metaService.get.mockImplementation(async (key: string) =>
      key === STORAGE_CHECK_KEY ? record : null
    );
    expect((await stepsFor({})).byKind.storage).toEqual({
      kind: "storage",
      status: "done",
      storage: "Vercel Blob",
    });

    storage.type = "local";
    expect((await stepsFor({})).byKind).not.toHaveProperty("storage");
    vi.stubEnv("VERCEL", "1");
    expect((await stepsFor({})).byKind.storage?.lostOnDeploy).toBe(true);
  });

  it("is open again once the media collection's folder changed, the storage the same", async () => {
    // A success recorded as the check route records it, through the folder uploads went to.
    storage.type = "s3";
    storage.prefix = "site-a/";
    const { adapter, folder } = mediaUploadRoute(getMediaStorage());
    const record = { ...storagePlace(adapter, folder), at: "2026-12-03" };
    services.metaService.get.mockImplementation(async (key: string) =>
      key === STORAGE_CHECK_KEY ? record : null
    );
    expect((await stepsFor({})).byKind.storage?.status).toBe("done");

    // The same bucket, uploads now under another folder its key may not reach.
    storage.prefix = "site-b/";
    expect((await stepsFor({})).byKind.storage?.status).toBe("open");
  });

  it("makes the whole answer not known when the last success could not be read", async () => {
    storage.type = "s3";
    services.metaService.get.mockRejectedValue(new Error("meta down"));
    expect((await stepsFor({})).answer).toEqual({ known: false });
  });
});

describe("picking a style", () => {
  it("waits for the style presets: drawn as later, and not counted", async () => {
    const { answer, byKind } = await stepsFor({});
    expect(byKind.style).toEqual({
      kind: "style",
      status: "open",
      later: true,
    });
    // Counted: the account, email and sample content (answered by the site); the style is drawn
    // but adds nothing.
    expect(answer.known && answer.steps.map(step => step.kind)).toEqual([
      "account",
      "email",
      "sample",
      "style",
    ]);
    expect(answer.known && { done: answer.done, total: answer.total }).toEqual({
      done: 2,
      total: 3,
    });
  });
});

describe("sample content once answered", () => {
  it("says whether it was loaded or declined", async () => {
    expect((await stepsFor({ sample: true })).byKind.sample).toEqual({
      kind: "sample",
      status: "done",
      answer: "loaded",
    });
  });
});

describe("the order, the count and the reader's skips", () => {
  async function everyStep(): Promise<SetupAnswer> {
    mayPerform.mockImplementation(async (action: string, resource: string) =>
      resource === "users" ? true : action === "update"
    );
    published.add("home");
    storage.type = "vercel-blob";
    services.singleRegistryService.getSingleBySlug.mockResolvedValue({
      tableName: "single_home",
    });
    services.adapter.selectOne.mockResolvedValue({
      created_at: at("2026-01-01T00:00:00Z"),
      updated_at: at("2026-01-01T00:00:00Z"),
    });
    return setupSteps(
      probeOf({
        collections: { slugs: ["posts"], reachable: true },
        singles: { slugs: ["home"], reachable: true },
        content: false,
        firstCreatable: "posts",
        sample: false,
      })
    );
  }

  it("offers the six first steps, then the content steps, and counts only done steps as done", async () => {
    const answer = await everyStep();
    expect(answer.known && answer.steps.map(step => step.kind)).toEqual([
      "account",
      "email",
      "storage",
      "sample",
      "style",
      "invite",
      "collection",
      "entry",
      "singles",
    ]);
    // Counted: all but the style. Done: the account and the collection.
    expect(
      answer.known && {
        done: answer.done,
        total: answer.total,
        skipped: answer.skipped,
      }
    ).toEqual({ done: 2, total: 8, skipped: 0 });
  });

  it("skips every open step the reader skipped but the account, and takes each skipped one out of the total", async () => {
    // Every kind named, the account included, as a value from another release could.
    const everyKind: ReadonlySet<string> = new Set(SETUP_STEP_KINDS);
    const skipped = withSkips(
      await everyStep(),
      everyKind as ReadonlySet<SkippableSetupStepKind>
    );
    expect(
      skipped.known && skipped.steps.map(step => [step.kind, step.status])
    ).toEqual([
      ["account", "done"],
      ["email", "skipped"],
      ["storage", "skipped"],
      ["sample", "skipped"],
      ["style", "skipped"],
      ["invite", "skipped"],
      ["collection", "done"],
      ["entry", "skipped"],
      ["singles", "skipped"],
    ]);
    // Counted: eight, the style left out. Skipped: six of them, which leave the total.
    expect(
      skipped.known && {
        done: skipped.done,
        total: skipped.total,
        skipped: skipped.skipped,
      }
    ).toEqual({ done: 2, total: 2, skipped: 6 });
  });

  it("keeps a sample step open while a load the site started stands, however the reader skipped it", () => {
    const run: SampleRun = {
      state: "unfinished",
      startedAt: "2026-01-01T00:00:00Z",
    };
    const answer: SetupAnswer = {
      known: true,
      steps: [{ kind: "sample", status: "open", run }],
      done: 0,
      total: 1,
      skipped: 0,
    };
    expect(withSkips(answer, skips("sample"))).toEqual(answer);
  });

  it("leaves a step already done as done, and an answer not known as not known", () => {
    const done: SetupAnswer = {
      known: true,
      steps: [{ kind: "invite", status: "done" }],
      done: 1,
      total: 1,
      skipped: 0,
    };
    expect(withSkips(done, skips("invite"))).toEqual(done);
    expect(withSkips({ known: false }, skips("invite"))).toEqual({
      known: false,
    });
  });
});

describe("a stored document written after it was created", () => {
  it("counts only a later write: equal instants are an untouched document", () => {
    expect(
      writtenSinceCreated({
        created_at: at("2026-01-01T00:00:00Z"),
        updated_at: at("2026-01-01T00:00:01Z"),
      })
    ).toBe(true);
    expect(
      writtenSinceCreated({
        created_at: at("2026-01-01T00:00:00Z"),
        updated_at: at("2026-01-01T00:00:00Z"),
      })
    ).toBe(false);
    expect(writtenSinceCreated({ created_at: "x", updated_at: "y" })).toBe(
      false
    );
  });
});

describe("answering each Single within a bound and a budget", () => {
  it("runs at most the limit at once", async () => {
    let inFlight = 0;
    let most = 0;
    const answers = await answeredWithin(
      Array.from({ length: 20 }, (_, i) => `s${i}`),
      async () => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise(resolve => setTimeout(resolve, 1));
        inFlight -= 1;
        return true;
      },
      8
    );
    expect(most).toBe(8);
    expect([...answers.values()].every(value => value === true)).toBe(true);
  });

  it('answers "unknown" for what is not answered within the budget', async () => {
    vi.useFakeTimers();
    try {
      const pending = answeredWithin(
        ["fast", "slow"],
        slug =>
          slug === "fast"
            ? Promise.resolve(true)
            : new Promise<boolean>(() => {}),
        8,
        100
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toEqual(
        new Map<string, boolean | "unknown">([
          ["fast", true],
          ["slow", "unknown"],
        ])
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the whole answer's deadline", () => {
  it("offers no step once the deadline cut a check short, and says the answer is not known", async () => {
    vi.useFakeTimers();
    try {
      const never = <T>() => new Promise<T>(() => {});
      mayPerform.mockImplementation(() => never());
      const probe: ConditionProbe = {
        ...probeOf({}),
        mayCreateCollection: () => never(),
        hasContent: () => never(),
        singlesRead: () => never(),
      };
      const pending = setupSteps(probe, 100);
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toEqual({ known: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts no read once the deadline has fired", async () => {
    vi.useFakeTimers();
    try {
      // Two Singles are two authorization groups: the first is one Single on
      // its own, so the caches it fills serve the rest. The first stalls past
      // the deadline and then answers.
      let release: (allowed: boolean) => void = () => {};
      mayPerform.mockImplementation((action: string, resource: string) =>
        action === "update" && resource === "home"
          ? new Promise<boolean>(resolve => {
              release = resolve;
            })
          : Promise.resolve(true)
      );
      published.add("home").add("about");
      const pending = setupSteps(
        probeOf({ singles: { slugs: ["home", "about"], reachable: true } }),
        100
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toEqual({ known: false });

      release(true);
      await vi.advanceTimersByTimeAsync(0);
      // 🔴 The race must stop the work, not only the wait.
      expect(mayPerform).not.toHaveBeenCalledWith("update", "about");
      expect(
        services.activityLogService.singlesWithRecordedSaves
      ).not.toHaveBeenCalled();
      expect(
        services.singleRegistryService.getSingleBySlug
      ).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves no timer behind once the answer is in", async () => {
    vi.useFakeTimers();
    try {
      await setupSteps(probeOf({ content: true }), 100);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
