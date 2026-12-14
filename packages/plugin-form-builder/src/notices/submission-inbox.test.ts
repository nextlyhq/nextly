/**
 * The "New form submissions" Inbox kind: what it declares, the words and
 * group it gives an item, where an item links, and when and for whom a stored
 * submission records one.
 *
 * Recording runs against a fake server context whose collection reads answer
 * from a map, so each case decides what the stored rows say and watches the
 * one `notices.record` call that results, or its absence beside a positive
 * control that does record.
 */
import { definePlugin, pluginAdminSlug } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import type { ResolvedFormBuilderConfig } from "../types";

import {
  NEW_SUBMISSIONS_KIND_KEY,
  newSubmissionsKind,
  newSubmissionWords,
  registerSubmissionInbox,
  signedInSubmitter,
  SUBMITTED_BY_CONTEXT,
  tellNamedPeople,
  withRenamedInboxKind,
} from "./submission-inbox";

type InboxContext = Parameters<typeof tellNamedPeople>[0];
type Row = Record<string, unknown>;

/**
 * A resolved configuration with the collection names given. A new object each
 * call: kinds are kept per configuration, so a test that installs a renamed
 * collection never leaks it into another.
 */
function config(
  slugs: { forms?: string; submissions?: string } = {}
): ResolvedFormBuilderConfig {
  return {
    formOverrides: {
      slug: slugs.forms ?? "forms",
      labels: { singular: "Form", plural: "Forms" },
    },
    formSubmissionOverrides: {
      slug: slugs.submissions ?? "form-submissions",
      labels: { singular: "Submission", plural: "Submissions" },
    },
  } as unknown as ResolvedFormBuilderConfig;
}

/** The collections as this site installed them, unlike the defaults. */
const SLUGS = { forms: "site-forms", submissions: "site-submissions" };

/** A value that must be present, or the test fails here rather than later. */
function present<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} is missing`);
  return value;
}

/**
 * A stored submission carrying a visitor's answers, and the form that names
 * two people; each case changes only what it is about.
 */
function storedRows(
  submission: Row = {},
  form: Row = {}
): Record<string, Record<string, Row>> {
  return {
    [SLUGS.submissions]: {
      s1: {
        id: "s1",
        form: "f1",
        status: "new",
        data: { email: "x@y", message: "secret answer" },
        ...submission,
      },
    },
    [SLUGS.forms]: {
      f1: {
        id: "f1",
        name: "Contact form",
        settings: { inboxRecipients: ["u1", "u2"] },
        ...form,
      },
    },
  };
}

/** A server context reading `rows`, with its recorder, logger and hooks. */
function inboxContext(
  rows: Record<string, Record<string, Row>>,
  options: {
    record?: (...args: unknown[]) => Promise<unknown>;
    withoutNotices?: boolean;
    listingFails?: boolean;
    /**
     * How the submissions collection's rules answer a reader, by user id: a
     * user found and let read, refused, no longer found, or a read that fails.
     */
    reader?: (
      userId: string
    ) => "reads" | "refused" | "missing" | "fails" | "deactivated";
    /** The submissions a rule narrows a reader to; every one when absent. */
    narrowedTo?: (userId: string) => readonly string[] | undefined;
  } = {}
) {
  const findEntryById = vi.fn(
    async (slug: string, id: string) => rows[slug]?.[id] ?? null
  );
  // Answers `where: { id: { in } }` from the same map, as the database would.
  const listEntries = vi.fn(
    async (slug: string, query: { where: { id: { in: string[] } } }) => {
      if (options.listingFails) throw new Error("database is down");
      const wanted = query.where.id.in;
      return {
        data: Object.values(rows[slug] ?? {}).filter(row =>
          wanted.includes(String(row.id))
        ),
      };
    }
  );
  const record = vi.fn(
    options.record ?? (async (..._args: unknown[]) => ({ recorded: 2 }))
  );
  const answerFor = (userId: string) => options.reader?.(userId) ?? "reads";
  // The system's read of an account, which refuses one no longer found as
  // core does.
  const findById = vi.fn(async (userId: string) => {
    if (answerFor(userId) === "missing") {
      throw Object.assign(new Error("User not found"), { code: "NOT_FOUND" });
    }
    // The account row, with columns no session of theirs carries.
    return {
      id: userId,
      email: `${userId}@example.com`,
      name: userId,
      tenant: "from-the-row",
      isActive: answerFor(userId) !== "deactivated",
    };
  });
  // A checked read as the user named, answered by the collection's rules.
  // A checked read as the user named, answered by the collection's rules:
  // refused, failing, or the asked ids the rule lets them read, as a filtered
  // list answers them.
  const checkedList = vi.fn(
    async (
      _slug: string,
      query: { where?: { id?: { in?: string[] } } },
      opts: { as?: string; user?: { id: string } }
    ) => {
      const userId = opts.user?.id ?? "";
      const answer = answerFor(userId);
      if (answer === "refused") {
        throw Object.assign(new Error("Forbidden"), { code: "FORBIDDEN" });
      }
      if (answer === "fails") throw new Error("database is down");
      const only = options.narrowedTo?.(userId);
      const asked = query.where?.id?.in ?? [];
      return {
        data: asked
          .filter(id => only === undefined || only.includes(id))
          .map(id => ({ id })),
      };
    }
  );
  const error = vi.fn();
  const warn = vi.fn();
  const on = vi.fn(
    (_event: string, _slug: string, _handler: (context: unknown) => unknown) =>
      undefined
  );
  const ctx = {
    services: {
      ownCollections: { findEntryById, listEntries },
      collections: { listEntries: checkedList },
      users: { findById },
    },
    logger: { error, warn, info: vi.fn(), debug: vi.fn() },
    hooks: { on },
    ...(options.withoutNotices ? {} : { notices: { record } }),
  } as unknown as InboxContext;
  return {
    ctx,
    record,
    error,
    warn,
    on,
    findEntryById,
    listEntries,
    findById,
    checkedList,
  };
}

/** The input of the one `record` call, checked to be the one. */
function onlyRecorded(record: { mock: { calls: unknown[][] } }) {
  expect(record).toHaveBeenCalledTimes(1);
  const [kind, input] = present(record.mock.calls[0], "the record call");
  return { kind, input: input as Record<string, unknown> };
}

/** Let every pending promise settle. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("the new-submissions kind's declaration", () => {
  it("is keyed in the plugin's own namespace", () => {
    const kind = newSubmissionsKind(config());
    expect(kind.key).toBe("nextlyhq-plugin-form-builder.new-submissions");
    expect(kind.key).toBe(NEW_SUBMISSIONS_KIND_KEY);
    expect(
      kind.key.startsWith(
        `${pluginAdminSlug("@nextlyhq/plugin-form-builder")}.`
      )
    ).toBe(true);
  });

  it("is an activity item about a form", () => {
    const kind = newSubmissionsKind(config());
    expect(kind.intent).toBe("activity");
    expect(kind.subjectType).toBe("form");
  });

  it("reaches only people who may read the submissions collection", () => {
    expect(newSubmissionsKind(config()).audience).toStrictEqual({
      action: "read",
      resource: "form-submissions",
    });
    expect(
      newSubmissionsKind(config({ submissions: "leads" })).audience
    ).toStrictEqual({ action: "read", resource: "leads" });
  });

  it("shows in the app and sends no email by default", () => {
    const kind = newSubmissionsKind(config());
    expect(kind.channels).toStrictEqual({ inApp: true, email: false });
    expect(kind.channels?.email).toBe(false);
  });

  it("is one kind per configuration", () => {
    const first = config();
    expect(newSubmissionsKind(first)).toBe(newSubmissionsKind(first));
    expect(newSubmissionsKind(config())).not.toBe(newSubmissionsKind(first));
  });

  it("is addressed to the submissions collection it is made for", () => {
    const installed = config();
    const renamed = newSubmissionsKind(installed, "leads");
    expect(renamed.audience).toEqual({ action: "read", resource: "leads" });
    expect(newSubmissionsKind(installed, "leads")).toBe(renamed);
    expect(newSubmissionsKind(installed)).not.toBe(renamed);
  });
});

describe("a renamed plugin's kind", () => {
  /** Another plugin kind, which a rename must leave as it is. */
  const other = {
    key: "elsewhere.kind",
    audience: { action: "read", resource: "x" },
  };

  /** The plugin as `formBuilder` hands it out, declaring the kind. */
  function declared(installed: ResolvedFormBuilderConfig) {
    const plugin = definePlugin({
      name: "@nextlyhq/plugin-form-builder",
      version: "1.0.0",
      nextly: ">=0.0.0",
      contributes: { notices: [newSubmissionsKind(installed), other] },
    } as never);
    return withRenamedInboxKind(plugin, installed);
  }

  /** The audiences a plugin's kinds are addressed to, in order. */
  const audiences = (plugin: ReturnType<typeof declared>) =>
    (plugin.contributes?.notices ?? []).map(kind => kind.audience);

  it("is addressed to the renamed submissions collection", () => {
    const installed = config();
    const renamed = present(
      declared(installed).rename,
      "rename"
    )({
      "form-submissions": "leads",
    });
    expect(audiences(renamed)).toEqual([
      { action: "read", resource: "leads" },
      other.audience,
    ]);
    // The same kind the recorder uses on that install.
    expect(renamed.contributes?.notices?.[0]).toBe(
      newSubmissionsKind(installed, "leads")
    );
  });

  it("keeps the rename through a later rename of another collection", () => {
    const first = present(
      declared(config()).rename,
      "rename"
    )({
      "form-submissions": "leads",
    });
    const second = present(first.rename, "rename")({ forms: "intake" });
    expect(audiences(second)[0]).toEqual({ action: "read", resource: "leads" });
  });

  it("stays addressed to the declared collection when it isn't renamed", () => {
    const renamed = present(
      declared(config()).rename,
      "rename"
    )({
      forms: "intake",
    });
    expect(audiences(renamed)[0]).toEqual({
      action: "read",
      resource: "form-submissions",
    });
  });
});

describe("an item's words", () => {
  const data = { formId: "f1", formName: "Contact form", submissionId: "s1" };

  it("names the form of one submission", () => {
    expect(newSubmissionWords(data, undefined)).toStrictEqual({
      title: "New submission on Contact form",
    });
    expect(newSubmissionWords(data, 1)).toStrictEqual({
      title: "New submission on Contact form",
    });
  });

  it("counts a form's submissions shown together", () => {
    expect(newSubmissionWords(data, 3)).toStrictEqual({
      title: "3 new submissions on Contact form",
    });
  });

  it("says 'a form' for a form with no name", () => {
    expect(
      newSubmissionWords(
        { formId: "f1", formName: "   ", submissionId: "s1" },
        undefined
      )
    ).toStrictEqual({ title: "New submission on a form" });
  });

  it("is what the kind renders", () => {
    const kind = newSubmissionsKind(config());
    expect(kind.render(data, { subjectGone: false })).toStrictEqual(
      newSubmissionWords(data, undefined)
    );
    expect(kind.render(data, { subjectGone: false, grouped: 4 })).toStrictEqual(
      { title: "4 new submissions on Contact form" }
    );
  });

  it("groups a person's items by form", () => {
    const group = present(newSubmissionsKind(config()).group, "group");
    expect(
      group({ formId: "f1", formName: "Contact form", submissionId: "s1" })
    ).toBe("f1");
    expect(
      group({ formId: "f1", formName: "Renamed", submissionId: "s2" })
    ).toBe(
      group({ formId: "f1", formName: "Contact form", submissionId: "s1" })
    );
    expect(
      group({ formId: "f2", formName: "Contact form", submissionId: "s3" })
    ).not.toBe(
      group({ formId: "f1", formName: "Contact form", submissionId: "s1" })
    );
  });
});

describe("an item's link", () => {
  it("leads to the form's submissions in the submissions list, each id encoded", async () => {
    const link = present(newSubmissionsKind(config()).link, "link");
    const links = await link(["f1", "a b"]);
    expect(links.get("f1")).toBe("/admin/collections/form-submissions?form=f1");
    expect(links.get("a b")).toBe(
      "/admin/collections/form-submissions?form=a%20b"
    );
  });

  it("follows the submissions collection's configured name", async () => {
    const link = present(
      newSubmissionsKind(config({ submissions: "intake" })).link,
      "link"
    );
    expect((await link(["f1"])).get("f1")).toBe(
      "/admin/collections/intake?form=f1"
    );
  });

  it("follows the name the submissions collection was installed under", async () => {
    const installed = config();
    const { ctx } = inboxContext({ "renamed-forms": { f1: { id: "f1" } } });
    registerSubmissionInbox(ctx, installed, {
      forms: "renamed-forms",
      submissions: "leads",
    });
    const link = present(newSubmissionsKind(installed, "leads").link, "link");
    expect((await link(["f1"])).get("f1")).toBe(
      "/admin/collections/leads?form=f1"
    );
  });

  it("leaves out a form deleted since, so core shows its items as gone", async () => {
    const installed = config();
    // f1 is stored; f2 was deleted.
    const { ctx, listEntries } = inboxContext(storedRows());
    registerSubmissionInbox(ctx, installed, SLUGS);
    const link = present(
      newSubmissionsKind(installed, SLUGS.submissions).link,
      "link"
    );
    const links = await link(["f1", "f2"]);
    expect([...links.keys()]).toEqual(["f1"]);
    // One read for the whole page of items, never one per item.
    expect(listEntries).toHaveBeenCalledTimes(1);
    expect(listEntries.mock.calls[0]?.[0]).toBe(SLUGS.forms);
  });

  it("links every form, and logs it, when which exist can't be read", async () => {
    const installed = config();
    const { ctx, error } = inboxContext(storedRows(), { listingFails: true });
    registerSubmissionInbox(ctx, installed, SLUGS);
    const link = present(
      newSubmissionsKind(installed, SLUGS.submissions).link,
      "link"
    );
    // A failed read must not show every item as gone.
    expect([...(await link(["f1", "f2"])).keys()]).toEqual(["f1", "f2"]);
    expect(error).toHaveBeenCalledWith(
      "Could not read which forms still exist for the Inbox",
      expect.objectContaining({
        kind: "form-submission-inbox-forms-not-read",
        error: "database is down",
      })
    );
  });
});

describe("who may be shown an item now", () => {
  const notices = [
    {
      id: "n1",
      subjectId: "f1",
      data: { formId: "f1", formName: "Contact", submissionId: "s1" },
    },
    {
      id: "n2",
      subjectId: "f2",
      data: { formId: "f2", formName: "Survey", submissionId: "s2" },
    },
  ];

  function judged(
    reader: NonNullable<Parameters<typeof inboxContext>[1]>["reader"],
    narrowedTo?: NonNullable<Parameters<typeof inboxContext>[1]>["narrowedTo"]
  ) {
    const installed = config();
    const parts = inboxContext(storedRows(), {
      reader,
      ...(narrowedTo === undefined ? {} : { narrowedTo }),
    });
    registerSubmissionInbox(parts.ctx, installed, SLUGS);
    const kind = newSubmissionsKind(installed, SLUGS.submissions);
    return {
      ...parts,
      readable: present(kind.readable, "readable"),
      visible: present(kind.visible, "visible"),
    };
  }

  it("shows a reader the submissions collection's rules let read every item, as stored", async () => {
    const { readable, visible, checkedList } = judged(() => "reads");
    const shown = await readable("u1", notices);
    expect([...shown.entries()]).toEqual([
      ["n1", notices[0]?.data],
      ["n2", notices[1]?.data],
    ]);
    expect(await visible("u1")).toBe(true);
    // Asked through the checked read, as that person, of the installed name,
    // naming them as a session does and nothing more of their row.
    expect(checkedList).toHaveBeenCalledWith(
      SLUGS.submissions,
      expect.anything(),
      {
        as: "user",
        user: { id: "u1", email: "u1@example.com", name: "u1" },
      }
    );
  });

  it("asks about the submission being recorded, and tells only someone who may read it", async () => {
    // A rule narrows u2 to submission s1.
    const { visible, checkedList } = judged(
      () => "reads",
      id => (id === "u2" ? ["s1"] : undefined)
    );
    const recording = (submissionId: string) => ({
      subjectId: "f1",
      data: { formId: "f1", formName: "Contact", submissionId },
    });
    expect(await visible("u2", recording("s1"))).toBe(true);
    expect(await visible("u2", recording("s9"))).toBe(false);
    expect(await visible("u1", recording("s9"))).toBe(true);
    // Each asked of that one submission, by id.
    expect(checkedList.mock.calls[0]?.[1]).toMatchObject({
      where: { id: { in: ["s1"] } },
    });
  });

  it("shows a reader a rule narrows only the items about submissions it lets them read", async () => {
    const { readable } = judged(
      () => "reads",
      id => (id === "u2" ? ["s2"] : undefined)
    );
    expect([...(await readable("u2", notices)).keys()]).toEqual(["n2"]);
    expect([...(await readable("u1", notices)).keys()]).toEqual(["n1", "n2"]);
  });

  it("asks once for a whole page of items, never once per item", async () => {
    const { readable, checkedList, findById } = judged(() => "reads");
    const page = Array.from({ length: 6 }, (_, n) => ({
      id: `n${n}`,
      subjectId: `f${n}`,
      data: { formId: `f${n}`, formName: `Form ${n}`, submissionId: `s${n}` },
    }));
    expect((await readable("u1", page)).size).toBe(6);
    expect(checkedList).toHaveBeenCalledTimes(1);
    expect(findById).toHaveBeenCalledTimes(1);
  });

  it("shows nothing to a reader the rules refuse, and logs nothing", async () => {
    const { readable, visible, warn } = judged(id =>
      id === "u2" ? "refused" : "reads"
    );
    expect((await readable("u2", notices)).size).toBe(0);
    expect(await visible("u2")).toBe(false);
    // The same rules still let someone else read.
    expect(await visible("u1")).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("shows nothing to a deactivated account, without asking the rules", async () => {
    const { readable, visible, checkedList } = judged(() => "deactivated");
    expect((await readable("off", notices)).size).toBe(0);
    expect(await visible("off")).toBe(false);
    expect(checkedList).not.toHaveBeenCalled();
  });

  it("shows nothing to an account no longer found", async () => {
    const { readable, visible, checkedList } = judged(() => "missing");
    expect((await readable("gone", notices)).size).toBe(0);
    expect(await visible("gone")).toBe(false);
    expect(checkedList).not.toHaveBeenCalled();
  });

  it("shows nothing, and logs it, when the rules can't be asked", async () => {
    const { readable, visible, warn } = judged(() => "fails");
    expect((await readable("u1", notices)).size).toBe(0);
    expect(await visible("u1")).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      "Could not tell whether a person may read submissions for the Inbox",
      expect.objectContaining({
        kind: "form-submission-inbox-reader-not-judged",
        error: "database is down",
      })
    );
  });

  it("shows nothing before the plugin has started", async () => {
    const kind = newSubmissionsKind(config(), "never-installed");
    expect(await present(kind.visible, "visible")("u1")).toBe(false);
    expect((await present(kind.readable, "readable")("u1", notices)).size).toBe(
      0
    );
  });
});

describe("telling the people a form names", () => {
  it("records one item for everyone named, carrying no answers", async () => {
    const { ctx, record, findEntryById } = inboxContext(storedRows());
    const kind = newSubmissionsKind(config());
    await tellNamedPeople(ctx, kind, SLUGS, "s1", "u7");

    const recorded = onlyRecorded(record);
    expect(recorded.kind).toBe(kind);
    expect(recorded.input).toStrictEqual({
      to: ["u1", "u2"],
      subjectId: "f1",
      occurrence: "s1",
      data: { formId: "f1", formName: "Contact form", submissionId: "s1" },
      actor: "u7",
    });
    expect(Object.keys(recorded.input.data as Row).sort()).toEqual([
      "formId",
      "formName",
      "submissionId",
    ]);
    expect(JSON.stringify(recorded.input)).not.toContain("x@y");
    expect(JSON.stringify(recorded.input)).not.toContain("secret answer");
    // The rows are read from the collections as installed.
    expect(findEntryById).toHaveBeenCalledWith(SLUGS.submissions, "s1");
    expect(findEntryById).toHaveBeenCalledWith(SLUGS.forms, "f1");
  });

  it("records nothing for a submission stored as spam", async () => {
    const { ctx, record } = inboxContext(storedRows({ status: "spam" }));
    await tellNamedPeople(ctx, newSubmissionsKind(config()), SLUGS, "s1", null);
    expect(record).not.toHaveBeenCalled();
  });

  it("records nothing when the form names no one", async () => {
    const withoutSettings = inboxContext(storedRows({}, { settings: null }));
    await tellNamedPeople(
      withoutSettings.ctx,
      newSubmissionsKind(config()),
      SLUGS,
      "s1",
      null
    );
    expect(withoutSettings.record).not.toHaveBeenCalled();

    const namingNoOne = inboxContext(
      storedRows({}, { settings: { inboxRecipients: [] } })
    );
    await tellNamedPeople(
      namingNoOne.ctx,
      newSubmissionsKind(config()),
      SLUGS,
      "s1",
      null
    );
    expect(namingNoOne.record).not.toHaveBeenCalled();
  });

  it("finds the form when the submission holds it as an object", async () => {
    const { ctx, record } = inboxContext(storedRows({ form: { id: "f1" } }));
    await tellNamedPeople(ctx, newSubmissionsKind(config()), SLUGS, "s1", null);
    expect(onlyRecorded(record).input).toMatchObject({
      to: ["u1", "u2"],
      subjectId: "f1",
    });
  });

  it("does nothing, and logs nothing, without the Inbox", async () => {
    const { ctx, error } = inboxContext(storedRows(), {
      withoutNotices: true,
    });
    await expect(
      tellNamedPeople(ctx, newSubmissionsKind(config()), SLUGS, "s1", null)
    ).resolves.toBeUndefined();
    // Reaching for a missing recorder would throw and be logged here.
    expect(error).not.toHaveBeenCalled();
  });

  it("logs a failed record without the answers, and never throws", async () => {
    const { ctx, record, error } = inboxContext(storedRows(), {
      record: async () => {
        throw new Error("database is down");
      },
    });
    await expect(
      tellNamedPeople(ctx, newSubmissionsKind(config()), SLUGS, "s1", "u7")
    ).resolves.toBeUndefined();
    expect(record).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    const [, logged] = present(error.mock.calls[0], "the logged call");
    expect(logged).toMatchObject({
      kind: "form-submission-inbox-not-recorded",
      submissionId: "s1",
      formId: "f1",
      error: "database is down",
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("x@y");
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret answer");
  });

  it("passes the submitting person through as the actor", async () => {
    const signedIn = inboxContext(storedRows());
    await tellNamedPeople(
      signedIn.ctx,
      newSubmissionsKind(config()),
      SLUGS,
      "s1",
      "u2"
    );
    expect(onlyRecorded(signedIn.record).input.actor).toBe("u2");

    const visitor = inboxContext(storedRows());
    await tellNamedPeople(
      visitor.ctx,
      newSubmissionsKind(config()),
      SLUGS,
      "s1",
      null
    );
    expect(onlyRecorded(visitor.record).input.actor).toBeNull();
  });
});

describe("recording each new submission once it commits", () => {
  /** Register, and answer the one hook it added. */
  function registered(rows = storedRows()) {
    const installed = config();
    const context = inboxContext(rows);
    registerSubmissionInbox(context.ctx, installed, SLUGS);
    expect(context.on).toHaveBeenCalledTimes(1);
    const [event, slug, handler] = present(
      context.on.mock.calls[0],
      "the hook registration"
    );
    return { ...context, installed, event, slug, handler };
  }

  /** An `afterCommit` that keeps its effect for the test to run. */
  function commitLater() {
    const effects: (() => unknown)[] = [];
    const afterCommit = vi.fn(async (effect: () => unknown) => {
      effects.push(effect);
    });
    return { afterCommit, effects };
  }

  it("hooks after-create on the installed submissions collection", () => {
    const { event, slug } = registered();
    expect(event).toBe("afterCreate");
    expect(slug).toBe(SLUGS.submissions);
  });

  it("records only once the write has committed", async () => {
    const { handler, record, installed } = registered();
    const { afterCommit, effects } = commitLater();

    await handler({ data: { id: "s1" }, user: { id: "u9" }, afterCommit });
    await settle();
    expect(afterCommit).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();

    await present(effects[0], "the committed effect")();
    const recorded = onlyRecorded(record);
    expect(recorded.kind).toBe(
      newSubmissionsKind(installed, SLUGS.submissions)
    );
    expect(recorded.input).toMatchObject({
      occurrence: "s1",
      subjectId: "f1",
      actor: "u9",
    });
  });

  it("records nothing for a write with no commit to wait for", async () => {
    const { handler, record } = registered();
    expect(handler({ data: { id: "s1" }, user: { id: "u9" } })).toBeUndefined();
    await settle();
    expect(record).not.toHaveBeenCalled();
  });

  it("gives no actor for a visitor's submission", async () => {
    const { handler, record } = registered();
    const { afterCommit, effects } = commitLater();
    await handler({ data: { id: "s1" }, afterCommit });
    await present(effects[0], "the committed effect")();
    expect(onlyRecorded(record).input.actor).toBeNull();
  });

  it("takes the actor a public door named, for a write made with no user", async () => {
    const { handler, record } = registered();
    const { afterCommit, effects } = commitLater();
    await handler({
      data: { id: "s1" },
      context: { [SUBMITTED_BY_CONTEXT]: "u7" },
      afterCommit,
    });
    await present(effects[0], "the committed effect")();
    expect(onlyRecorded(record).input.actor).toBe("u7");
  });
});

describe("the signed-in person sending a submission", () => {
  const SUBMIT = "http://localhost/api/forms/contact/submit";
  /** A post to the submit route, sent from `origin`, or with none. */
  const postFrom = (origin?: string) =>
    new Request(SUBMIT, {
      method: "POST",
      headers: origin === undefined ? {} : { origin },
    });
  const request = postFrom("http://localhost");

  /** A plugin context whose session read is `currentUser`. */
  const authWith = (currentUser: (request: Request) => Promise<unknown>) =>
    ({ auth: { currentUser } }) as unknown as Parameters<
      typeof signedInSubmitter
    >[0];

  it("is the session's user, read from the request on the server", async () => {
    const currentUser = vi.fn(async () => ({ id: "u7", email: "a@b" }));
    expect(await signedInSubmitter(authWith(currentUser), request)).toBe("u7");
    expect(currentUser).toHaveBeenCalledWith(request);
  });

  it("is no one for a visitor", async () => {
    const currentUser = vi.fn(async () => null);
    expect(
      await signedInSubmitter(authWith(currentUser), request)
    ).toBeUndefined();
  });

  it("is no one, reading no session, for a post another site sent", async () => {
    const currentUser = vi.fn(async () => ({ id: "u7", email: "a@b" }));
    for (const sent of [postFrom("https://elsewhere.example"), postFrom()]) {
      expect(
        await signedInSubmitter(authWith(currentUser), sent)
      ).toBeUndefined();
    }
    // Core would refuse that session as a forged write and record it.
    expect(currentUser).not.toHaveBeenCalled();
  });

  it("is no one, and never throws, when the session can't be read", async () => {
    const currentUser = vi.fn(async () => {
      throw new Error("session store is down");
    });
    expect(
      await signedInSubmitter(authWith(currentUser), request)
    ).toBeUndefined();
  });
});
