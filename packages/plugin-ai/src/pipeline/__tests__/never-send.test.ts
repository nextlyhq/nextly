/**
 * What a run gathers to send: the fields its task declares and nothing else,
 * with passwords, keys and tokens, users' email addresses, form submissions
 * and every field on the site's never-send list left out by name, and each
 * left-out field noted by where it was, never by its value.
 */
import { describe, expect, it } from "vitest";

import { pipelineRunner, pipelineSteps } from "../runner";
import type { PipelineRun } from "../types";

import {
  altTextTask,
  completion,
  noTracer,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";

const SECRET_VALUES = [
  "hunter2-password",
  "sk-live-api-key",
  "tok-refresh",
  "person@example.com",
  "a-visitor-message",
  "owner-hidden",
  "pin-1234",
];

/** The data step's answer for a run of a task reading `reads` on `collection/e1`. */
async function gathered(
  collection: string,
  reads: readonly string[],
  entry: Record<string, unknown>,
  input: unknown = { image: "x.jpg" },
  neverSend: { collection: string; field: string }[] = []
) {
  const task = altTextTask({ reads });
  const site = siteWith({ [`${collection}/e1`]: entry }, neverSend, {
    accounts: ["pin"],
  });
  const steps = pipelineSteps(runtimeOver(transport(() => Promise.reject())), {
    site,
    tracer: noTracer,
  });
  const run: PipelineRun = {
    request: {
      ...requestFor(task, input),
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
  };
  return { data: await steps.data(run), site };
}

describe("the content a run gathers", () => {
  it("is the declared fields only, with secrets, the never-send list and password fields left out", async () => {
    const { data } = await gathered(
      "accounts",
      ["title", "password", "apiKey", "refresh_token", "pin", "bio", "profile"],
      {
        title: "Spring ride",
        password: "hunter2-password",
        apiKey: "sk-live-api-key",
        refresh_token: "tok-refresh",
        pin: "pin-1234",
        bio: "owner-hidden",
        profile: { city: "Lahore", secretAnswer: "owner-hidden" },
        undeclared: "never read into the request",
      },
      { image: "x.jpg", accessKey: "sk-live-api-key" },
      [{ collection: "accounts", field: "bio" }]
    );

    expect(data.content).toEqual({
      input: { image: "x.jpg" },
      entry: {
        collection: "accounts",
        id: "e1",
        fields: { title: "Spring ride", profile: { city: "Lahore" } },
      },
    });
    expect([...data.leftOut].sort()).toEqual(
      [
        "entry.apiKey",
        "entry.bio",
        "entry.password",
        "entry.pin",
        "entry.profile.secretAnswer",
        "entry.refresh_token",
        "input.accessKey",
      ].sort()
    );
    for (const value of SECRET_VALUES) {
      expect(JSON.stringify(data)).not.toContain(value);
    }
  });

  it("leaves out a user's email address", async () => {
    const { data } = await gathered("users", ["name", "email"], {
      name: "Ayesha",
      email: "person@example.com",
    });
    expect(data.content.entry?.fields).toEqual({ name: "Ayesha" });
    expect(data.leftOut).toEqual(["entry.email"]);
  });

  it("sends nothing of a form submission, and doesn't even read it", async () => {
    const { data, site } = await gathered("form-submissions", ["message"], {
      message: "a-visitor-message",
    });
    expect(data.content.entry?.fields).toEqual({});
    expect(data.leftOut).toEqual(["entry.message"]);
    expect(site.reads).toEqual([]);
  });

  it("reads nothing for a task that declares no fields", async () => {
    const { data, site } = await gathered("posts", [], { title: "x" });
    expect(data.content).toEqual({ input: { image: "x.jpg" } });
    expect(site.reads).toEqual([]);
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
