/**
 * What a run gathers to send: the fields its task declares and nothing else,
 * with what the site never sends left out of the entry and of the run's
 * input alike, at any depth: secret and email-like names (matched by word),
 * password fields, the owner's never-send list (by dotted path, whatever its
 * case), and all of a collection of form submissions. Each part left out is
 * noted by where it was, never by its value, and counted on the usage core
 * gets. A never-send list that can't be read refuses the run.
 */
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
  ])("holds back %s", async name => {
    const { data } = await gathered("posts", [name], { [name]: "s3cret" });
    expect(data.leftOut).toEqual([`entry.${name}`]);
    expect(JSON.stringify(data.content)).not.toContain("s3cret");
  });

  it.each(["title", "keywords", "monkey", "description", "author", "passport"])(
    "sends %s",
    async name => {
      const { data } = await gathered("posts", [name], { [name]: "kept" });
      expect(data.leftOut).toEqual([]);
      expect(data.content.entry?.fields).toEqual({ [name]: "kept" });
    }
  );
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
          passwordFields: new Set(["doorCode", "settings.lockNumber"]),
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
      { "site-settings": { exists: false } }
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
