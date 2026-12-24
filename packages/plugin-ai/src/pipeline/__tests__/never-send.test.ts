/**
 * What a run gathers to send: the fields its task declares and nothing else,
 * with what the site never sends left out of the entry and of the run's
 * input alike, at any depth: secret and email-like names (matched by word),
 * password fields, the owner's never-send list (by dotted path, whatever its
 * case), and all of a collection of form submissions. Each part left out is
 * noted by where it was, never by its value, and counted on the usage core
 * gets. A never-send list that can't be read refuses the run.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { createNeverSendStore } from "../never-send-store";
import { holdsSubmissions } from "../never-send";
import { pipelineRunner, pipelineSteps } from "../runner";
import type { CollectionFacts } from "../site";
import type { PipelineRun } from "../types";

import {
  altTextTask,
  completion,
  noTracer,
  rejection,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";

/** The data step's answer for a run of a task reading `reads` on `collection/e1`. */
async function gathered(
  collection: string,
  reads: readonly string[],
  entry: Record<string, unknown>,
  options: {
    input?: unknown;
    neverSend?: { collection: string; field: string }[];
    facts?: Partial<CollectionFacts>;
  } = {}
) {
  const task = altTextTask({ reads });
  const site = siteWith(
    { [`${collection}/e1`]: entry },
    options.neverSend ?? [],
    { [collection]: options.facts ?? {} }
  );
  const steps = pipelineSteps(runtimeOver(transport(() => Promise.reject())), {
    site,
    tracer: noTracer,
  });
  const run: PipelineRun = {
    request: {
      ...requestFor(task, options.input ?? { image: "x.jpg" }),
      target: { collection, id: "e1" },
    },
    task,
    role: {
      role: "fast",
      provider: "box",
      model: "m1",
      tested: "untested",
      setIn: "config",
    },
    startedAt: Date.now(),
    runId: "0190a7f0-0000-7000-8000-000000000002",
  };
  return { data: await steps.data(run), site };
}

describe("names that mark a secret, matched by word", () => {
  it.each([
    "stripeKey",
    "signingKey",
    "sshKey",
    "pwd",
    "otp",
    "passwordHash",
    "sessionId",
    "api_key",
    "API-KEY",
    "authToken",
    "pin",
    "salt",
    "cookies",
    "bearer",
    "clientSecret",
    "refreshtoken",
    "authorization",
    "jwt",
    "passcode",
    "privkey",
    "mfaSecretBackup",
    "mfa",
    "recoveryCodes",
    "accessCode",
  ])("holds back %s", async name => {
    const { data } = await gathered("posts", [name], { [name]: "s3cret" });
    expect(data.leftOut).toEqual([`entry.${name}`]);
    expect(JSON.stringify(data.content)).not.toContain("s3cret");
  });

  it.each([
    "title",
    "keywords",
    "monkey",
    "description",
    "author",
    "passport",
    "recover",
    "accessible",
  ])("sends %s", async name => {
    const { data } = await gathered("posts", [name], { [name]: "kept" });
    expect(data.leftOut).toEqual([]);
    expect(data.content.entry?.fields).toEqual({ [name]: "kept" });
  });
});

describe("email-like names, at any depth", () => {
  it("holds back email, e_mail, e-mail and contactEmail, in groups, lists and related entries", async () => {
    const { data } = await gathered(
      "posts",
      ["contact", "author", "blocks", "e-mail"],
      {
        contact: { contactEmail: "a@example.com", city: "Lahore" },
        author: { id: "u1", email: "b@example.com", name: "A" },
        blocks: [{ blockType: "cta", e_mail: "c@example.com", label: "Go" }],
        "e-mail": "d@example.com",
      }
    );
    expect(data.content.entry?.fields).toEqual({
      contact: { city: "Lahore" },
      author: { id: "u1", name: "A" },
      blocks: [{ blockType: "cta", label: "Go" }],
    });
    expect([...data.leftOut].sort()).toEqual(
      [
        "entry.author.email",
        "entry.blocks.0.e_mail",
        "entry.contact.contactEmail",
        "entry.e-mail",
      ].sort()
    );
    expect(JSON.stringify(data)).not.toContain("example.com");
  });

  it("sends names that only look like it", async () => {
    const { data } = await gathered("posts", ["mailingAddress", "emailed"], {
      mailingAddress: "Street 1",
      emailed: true,
    });
    expect(data.leftOut).toEqual([]);
  });
});

describe("the owner's never-send list", () => {
  it("matches dotted paths into groups, repeaters and blocks, whatever their case", async () => {
    const { data } = await gathered(
      "posts",
      ["profile", "notes", "blocks", "title"],
      {
        profile: { phone: "+92-300", city: "Lahore" },
        notes: "private",
        blocks: [{ blockType: "cta", label: "Go", phone: "+92-301" }],
        title: "Spring",
      },
      {
        neverSend: [
          { collection: "POSTS", field: "Profile.Phone" },
          { collection: "posts", field: "NOTES" },
          { collection: "posts", field: "blocks.phone" },
          { collection: "pages", field: "title" },
        ],
      }
    );
    expect(data.content.entry?.fields).toEqual({
      profile: { city: "Lahore" },
      blocks: [{ blockType: "cta", label: "Go" }],
      title: "Spring",
    });
    expect([...data.leftOut].sort()).toEqual(
      ["entry.blocks.0.phone", "entry.notes", "entry.profile.phone"].sort()
    );
  });

  it("holds back password fields the site records, nested ones too", async () => {
    const { data } = await gathered(
      "accounts",
      ["doorCode", "settings"],
      { doorCode: "1234", settings: { lockNumber: "4321", theme: "dark" } },
      {
        facts: {
          heldBackPaths: new Set(["doorCode", "settings.lockNumber"]),
        },
      }
    );
    expect(data.content.entry?.fields).toEqual({
      settings: { theme: "dark" },
    });
    expect([...data.leftOut].sort()).toEqual(
      ["entry.doorCode", "entry.settings.lockNumber"].sort()
    );
  });
});

describe("the run's input", () => {
  it("leaves out secret and email-like names and the target collection's listed fields", async () => {
    const { data } = await gathered(
      "posts",
      [],
      {},
      {
        input: {
          hint: "kept",
          contactEmail: "a@example.com",
          apiKey: "sk-in-input",
          notes: "listed",
          nested: { password: "p", ok: 1 },
        },
        neverSend: [{ collection: "posts", field: "notes" }],
      }
    );
    expect(data.content).toEqual({
      input: { hint: "kept", nested: { ok: 1 } },
    });
    expect([...data.leftOut].sort()).toEqual(
      [
        "input.apiKey",
        "input.contactEmail",
        "input.nested.password",
        "input.notes",
      ].sort()
    );
  });

  it("is left out whole when the input itself is an email address, or a list of them", async () => {
    const one = await gathered("posts", [], {}, { input: "alice@example.com" });
    expect(JSON.stringify(one.data.content)).not.toContain("alice@");
    expect(one.data.leftOut).toEqual(["input"]);
    const many = await gathered(
      "posts",
      [],
      {},
      { input: ["bob@example.com", "a caption"] }
    );
    expect(JSON.stringify(many.data.content)).not.toContain("bob@");
    expect(many.data.content).toEqual({ input: ["a caption"] });
    expect(many.data.leftOut).toEqual(["input.0"]);
  });

  it("is sent as it is when the input is a plain value that holds nothing kept back", async () => {
    const { data } = await gathered("posts", [], {}, { input: "a caption" });
    expect(data.content).toEqual({ input: "a caption" });
    expect(data.leftOut).toEqual([]);
  });

  it("is left out whole when the input isn't plain data", async () => {
    const { data } = await gathered("posts", [], {}, { input: new Map() });
    expect(data.content).toEqual({ input: undefined });
    expect(data.leftOut).toEqual(["input"]);
  });

  it("is left out whole when the target holds form submissions", async () => {
    const { data, site } = await gathered(
      "visitor-messages",
      ["message"],
      { message: "a visitor wrote this" },
      {
        input: { hint: "a visitor wrote this too" },
        facts: { holdsSubmissions: true },
      }
    );
    expect(JSON.stringify(data.content)).not.toContain("visitor wrote");
    expect([...data.leftOut].sort()).toEqual(["entry.message", "input"]);
    expect(site.reads).toEqual([]);
  });
});

describe("form submissions", () => {
  it("are known by what the form builder registers, under any slug, and by a slug that says so", () => {
    const fromForms = "plugin:@nextlyhq/plugin-form-builder";
    expect(
      holdsSubmissions("visitor-messages", fromForms, [
        "message",
        "submittedAt",
      ])
    ).toBe(true);
    expect(holdsSubmissions("contact-submissions", "ui", [])).toBe(true);
    // The form builder's forms themselves, and another plugin's collection.
    expect(holdsSubmissions("forms", fromForms, ["title", "fields"])).toBe(
      false
    );
    expect(
      holdsSubmissions("visitor-messages", "plugin:@acme/other", [
        "submittedAt",
      ])
    ).toBe(false);
  });
});

describe("values that aren't plain", () => {
  it("sends a date as its ISO text", async () => {
    const when = new Date("2026-12-15T10:00:00.000Z");
    const { data } = await gathered("posts", ["publishedAt", "meta"], {
      publishedAt: when,
      meta: { reviewedAt: when },
    });
    expect(data.content.entry?.fields).toEqual({
      publishedAt: "2026-12-15T10:00:00.000Z",
      meta: { reviewedAt: "2026-12-15T10:00:00.000Z" },
    });
  });
});

describe("a never-send list that can't be read", () => {
  it("is read as unreadable, never as empty", async () => {
    const row = {
      where: () => row,
      first: () => Promise.resolve({ key: "never-send", value: { x: 1 } }),
    };
    const db = {
      table: () => ({ key: "key" }),
      select: () => row,
    } as unknown as Parameters<typeof createNeverSendStore>[0];
    expect(await rejection(createNeverSendStore(db).read())).toMatchObject({
      logContext: { reason: "ai-never-send-unreadable" },
    });
  });

  it("refuses the run, sending nothing", async () => {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const unreadable = new Error("the never-send list can't be read");
    const refused = await rejection(
      pipelineRunner(runtimeOver(fetch), {
        site: siteWith({ "posts/p1": { title: "x" } }, unreadable),
        tracer: noTracer,
      }).run(requestFor(altTextTask()))
    );
    expect(refused).toBe(unreadable);
    expect(fetch.bodies).toHaveLength(0);
  });
});

describe("a run about no one entry", () => {
  it("is refused when its task reads fields of a collection named without an entry, before anything is read or sent", async () => {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const site = siteWith({});
    const task = altTextTask();
    const refused = await rejection(
      pipelineRunner(runtimeOver(fetch), { site, tracer: noTracer }).run({
        ...requestFor(task),
        target: { collection: "posts" },
      })
    );
    expect(refused).toMatchObject({ code: "AI_TARGET_NOT_AN_ENTRY" });
    expect(fetch.bodies).toHaveLength(0);
    expect(site.reads).toEqual([]);
  });

  it("reads a Single, which the site has as no collection, by its slug", async () => {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const site = siteWith(
      { "site-settings": { title: "Ride on", body: "Every day." } },
      [],
      { "site-settings": { kind: "single" } }
    );
    await pipelineRunner(runtimeOver(fetch), { site, tracer: noTracer }).run({
      ...requestFor(altTextTask()),
      target: { collection: "site-settings" },
    });
    expect(site.reads).toEqual(["site-settings"]);
    expect(JSON.stringify(fetch.bodies)).toContain("Ride on");
  });
});

describe("a run with no reader", () => {
  it("is refused when its task reads content, reading and sending nothing", async () => {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const site = siteWith({ "posts/p1": { title: "x" } });
    const { content: _reader, ...trusted } = requestFor(altTextTask());
    const refused = await rejection(
      pipelineRunner(runtimeOver(fetch), { site, tracer: noTracer }).run({
        ...trusted,
        personId: null,
      })
    );
    expect(refused).toMatchObject({ code: "AI_RUN_HAS_NO_READER" });
    expect(fetch.bodies).toHaveLength(0);
    expect(site.reads).toEqual([]);
  });

  it("runs a task that reads nothing, on its input alone", async () => {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const { content: _reader, ...trusted } = requestFor(
      altTextTask({ reads: [] })
    );
    const outcome = await pipelineRunner(runtimeOver(fetch), {
      site: siteWith({}),
      tracer: noTracer,
    }).run({ ...trusted, personId: null });
    expect(outcome.output).toEqual({ alt: "A red bicycle." });
  });
});

describe("the count of fields left out", () => {
  it("is on the usage the run hands back to core, as a count and nothing else", async () => {
    const task = altTextTask({ reads: ["title", "password", "apiKey"] });
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const outcome = await pipelineRunner(runtimeOver(fetch), {
      site: siteWith({
        "posts/p1": {
          title: "Spring ride",
          password: "hunter2-password",
          apiKey: "sk-live-api-key",
        },
      }),
      tracer: noTracer,
    }).run(requestFor(task, { image: "x.jpg", accessKey: "sk-live-api-key" }));

    expect(outcome.usage).toMatchObject({ fieldsLeftOut: 3 });
    expect(JSON.stringify(outcome.usage)).not.toContain("password");
    expect(JSON.stringify(fetch.bodies)).not.toContain("hunter2-password");
  });
});

describe("fields held back by their type, and email addresses by their value", () => {
  it("holds back an email-typed field whatever its name, and lists of email addresses or one alone", async () => {
    const { data } = await gathered(
      "posts",
      ["replyTo", "watchers", "contactInfo", "tags", "title"],
      {
        replyTo: "reply@example.com",
        watchers: ["a@example.com", "b@example.org"],
        contactInfo: "c@example.net",
        tags: ["bikes", "spring"],
        title: "Spring",
      },
      { facts: { heldBackPaths: new Set(["replyto"]) } }
    );
    expect(data.content.entry?.fields).toEqual({
      tags: ["bikes", "spring"],
      title: "Spring",
    });
    expect([...data.leftOut].sort()).toEqual(
      ["entry.contactInfo", "entry.replyTo", "entry.watchers"].sort()
    );
  });
});

describe("values that aren't plain data", () => {
  it("leaves out class instances and maps, counted, and sends dates as text", async () => {
    class Point {
      constructor(
        readonly x: number,
        readonly y: number
      ) {}
    }
    const { data } = await gathered(
      "posts",
      ["where", "lookup", "when", "title"],
      {
        where: new Point(1, 2),
        lookup: new Map([["k", "v"]]),
        when: new Date("2026-12-15T10:00:00.000Z"),
        title: "Spring",
      },
      { input: { hint: "kept", extra: new Map() } }
    );
    expect(data.content).toEqual({
      input: { hint: "kept" },
      entry: {
        collection: "posts",
        id: "e1",
        fields: { when: "2026-12-15T10:00:00.000Z", title: "Spring" },
      },
    });
    expect([...data.leftOut].sort()).toEqual(
      ["entry.lookup", "entry.where", "input.extra"].sort()
    );
  });
});

describe("what the site's registry says of the target", () => {
  /** A run of a task reading `title` on `target`, with `facts` for `posts`. */
  async function runOn(
    target: { collection: string; id?: string } | null,
    facts: Partial<CollectionFacts> | Error,
    entries: Record<string, Record<string, unknown>> = {
      "posts/p1": { title: "Spring" },
    }
  ) {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const site = siteWith(entries, [], {
      [target?.collection ?? "posts"]: facts,
    });
    const outcome = await pipelineRunner(runtimeOver(fetch), {
      site,
      tracer: noTracer,
    })
      .run({ ...requestFor(altTextTask({ reads: ["title"] })), target })
      .then(
        output => ({ output, error: undefined }),
        (error: unknown) => ({ output: undefined, error })
      );
    return { ...outcome, site, fetch };
  }

  it("refuses an entry of a collection the registry says the site doesn't have, reading and sending nothing", async () => {
    const { error, site, fetch } = await runOn(
      { collection: "posts", id: "p1" },
      { kind: "none" }
    );
    expect(error).toMatchObject({ code: "AI_TARGET_NOT_FOUND" });
    expect(site.reads).toEqual([]);
    expect(fetch.bodies).toHaveLength(0);
  });

  it("refuses the run when the registry can't be read, never reading it as nothing held back", async () => {
    const unreadable = new Error("the registry can't be read");
    const { error, fetch } = await runOn(
      { collection: "posts", id: "p1" },
      unreadable
    );
    expect(error).toBe(unreadable);
    expect(fetch.bodies).toHaveLength(0);
  });

  it("refuses a Single the registry doesn't have", async () => {
    const { error, site } = await runOn(
      { collection: "settings" },
      { kind: "none" }
    );
    expect(error).toMatchObject({ code: "AI_TARGET_NOT_FOUND" });
    expect(site.reads).toEqual([]);
  });

  it("refuses an entry that isn't there, or that the caller can't see, rather than sending nothing for it", async () => {
    const { error, fetch } = await runOn(
      { collection: "posts", id: "gone" },
      {}
    );
    expect(error).toMatchObject({ code: "AI_TARGET_NOT_FOUND" });
    expect(fetch.bodies).toHaveLength(0);
  });

  it("refuses an entry its caller may not read, which core answers as missing", async () => {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const site = {
      ...siteWith({}),
      readTarget: () => Promise.reject(NextlyError.notFound()),
    };
    const refused = await rejection(
      pipelineRunner(runtimeOver(fetch), { site, tracer: noTracer }).run(
        requestFor(altTextTask({ reads: ["title"] }))
      )
    );
    expect(refused).toMatchObject({ code: "AI_TARGET_NOT_FOUND" });
    expect(fetch.bodies).toHaveLength(0);
  });

  it("refuses a task that reads fields on a run with no target at all", async () => {
    const { error, fetch } = await runOn(null, {});
    expect(error).toMatchObject({ code: "AI_TARGET_NOT_AN_ENTRY" });
    expect(fetch.bodies).toHaveLength(0);
  });
});
