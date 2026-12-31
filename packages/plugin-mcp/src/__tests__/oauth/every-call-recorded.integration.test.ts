/**
 * Every tool call the endpoint is sent, as the site's activity log keeps it, on
 * every configured dialect: one row for each, whoever calls and however it
 * ends, and never what an input held.
 *
 * The plausible broken record: one that misses what the protocol library
 * refuses before a tool runs; one that writes an input the caller made up, or a
 * collection that isn't there, since those look like names; one that names the
 * key's maker or nobody; one whose failure becomes the call's; and one that
 * anybody without a credential can fill.
 */
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { trace } from "@opentelemetry/api";
import { defineSingle, text } from "nextly/config";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CHANGING_TOOLS } from "../../tools/changing";
import {
  bearer,
  callTool,
  dataOf,
  draft,
  keyGranting,
  listTools,
  params,
  post,
  refusalOf,
  reviewCollections,
  trustedSeen,
  type DocRef,
  type ListedTool,
} from "../helpers";

import {
  anotherPerson,
  APP_DOCUMENT,
  bootSignIn,
  connected,
  endInstall,
  HOST,
  ISSUER,
  type Credential,
  type SignInInstall,
} from "./sign-in-install";

type Json = Record<string, unknown>;

const DRAFT_POSTS = { level: "draft", collections: ["posts"] };
/** What a person needs to read and submit both collections. */
const BOTH = ["read-posts", "update-posts", "read-letters", "update-letters"];
/** In every value these tests send that names nothing, so none can hide. */
const PLANT = "planted";
const PLANTED_NUMBER = 918_273_645;
/** A request's ID as its caller would have it. */
const CHOSEN_ID = "chosen-by-the-caller";
/** The log's parameter for each of the plugin's filters. */
const BY_APP = "nextlyhq-plugin-mcp.app";
const BY_CONNECTION = "nextlyhq-plugin-mcp.connection";

/** A stored row, its facts read whichever way the database holds JSON. */
interface Row {
  readonly action: string;
  readonly actorType: string;
  readonly userId: string;
  readonly agentName: string | null;
  readonly door: string | null;
  readonly credentialId: string | null;
  readonly facts: Json;
}

const callOf = (id: number | string, name: unknown, args: unknown = {}) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

/** One request to the endpoint holding `body`, read to its end. */
async function send(
  install: SignInInstall,
  credential: Credential,
  body: unknown
): Promise<{ response: Response; text: string }> {
  const response = await install.handlers.POST(
    post(body, { "mcp-protocol-version": "2025-11-25", ...credential }),
    params("mcp")
  );
  return { response, text: await response.text() };
}

/**
 * Values of `schema`'s kind that name nothing here: at least one for each branch
 * of a union, and for an object one with every input, and one with each optional
 * input alone, since a tool may take either of two and not both.
 */
function planted(schema: Json, root: Json = schema): unknown[] {
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.split("/").at(-1) ?? "";
    const known = (root.$defs ?? root.definitions) as Json;
    return planted(known[name] as Json, root);
  }
  const several = (schema.anyOf ?? schema.oneOf) as Json[] | undefined;
  if (several !== undefined) {
    return several.flatMap(each => planted(each, root));
  }
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case "object":
      return plantedObjects(schema, root);
    case "array":
      return planted((schema.items ?? {}) as Json, root).map(item => [item]);
    case "integer":
    case "number": {
      const most = Number(schema.maximum ?? Number.POSITIVE_INFINITY);
      return [Math.min(PLANTED_NUMBER, most)];
    }
    case "boolean":
      return [true];
    case "null":
      return [null];
    default:
      return [`${PLANT}-text`];
  }
}

function plantedObjects(schema: Json, root: Json): Json[] {
  const inputs = Object.entries((schema.properties ?? {}) as Json).map(
    ([name, each]) => ({ name, values: planted(each as Json, root) })
  );
  const needed = new Set((schema.required ?? []) as string[]);
  /** One of each input `takes` keeps, then each other value it can have. */
  const objects = (takes: (name: string) => boolean): Json[] => {
    const kept = inputs.filter(({ name }) => takes(name));
    const first = Object.fromEntries(
      kept.map(({ name, values }) => [name, values[0]])
    );
    return [
      first,
      ...kept.flatMap(({ name, values }) =>
        values.slice(1).map(value => ({ ...first, [name]: value }))
      ),
    ];
  };
  return [
    ...objects(() => true),
    ...inputs
      .filter(({ name }) => !needed.has(name))
      .flatMap(optional =>
        objects(name => needed.has(name) || name === optional.name)
      ),
  ];
}

describe.each(getConfiguredTestDialects())(
  "every call at the endpoint (%s)",
  dialect => {
    afterEach(async () => {
      vi.restoreAllMocks();
      trace.disable();
      await endInstall();
    });

    async function boot(
      parts: Parameters<typeof bootSignIn>[1] = {}
    ): Promise<SignInInstall & { post: DocRef }> {
      const install = await bootSignIn(dialect, parts, ISSUER, {
        content: {
          localization: { locales: ["en", "es"], defaultLocale: "en" },
          collections: reviewCollections,
          singles: [
            defineSingle({
              slug: "homepage",
              fields: [text({ name: "title" })],
            }),
          ],
        },
      });
      return { ...install, post: await draft(install.handle, "posts") };
    }

    /** The rows of tool calls, in no particular order: some share one second. */
    async function rowsOf({ handle }: SignInInstall): Promise<Row[]> {
      const rows = await handle.adapter.select<Json>("activity_log", {
        where: {
          and: [{ column: "collection", op: "=", value: "operation-runs" }],
        },
      });
      return rows.map(({ metadata, ...row }) => ({
        ...(row as unknown as Omit<Row, "facts">),
        facts: (typeof metadata === "string"
          ? JSON.parse(metadata)
          : (metadata ?? {})) as Json,
      }));
    }

    /** What both of the log's records hold, as text, and what the server logged. */
    async function everythingKept(
      { handle }: SignInInstall,
      logged: readonly string[]
    ): Promise<string> {
      const kept = await Promise.all(
        ["activity_log", "audit_log"].map(table =>
          handle.adapter.select<Json>(table)
        )
      );
      return [JSON.stringify(kept), ...logged].join("\n");
    }

    /** What the server says in its log from now on. */
    function listenToTheLog(): string[] {
      const said: string[] = [];
      const keep = (...parts: unknown[]) => {
        said.push(
          parts
            .map(part =>
              typeof part === "string" ? part : (JSON.stringify(part) ?? "")
            )
            .join(" ")
        );
      };
      for (const level of ["debug", "info", "log", "warn", "error"] as const) {
        vi.spyOn(console, level).mockImplementation(keep);
      }
      for (const stream of [process.stdout, process.stderr]) {
        vi.spyOn(stream, "write").mockImplementation(chunk => {
          keep(
            typeof chunk === "string" ? chunk : Buffer.from(chunk).toString()
          );
          return true;
        });
      }
      return said;
    }

    /** Everything the site's own tracer is told from now on. */
    function listenToTraces(): string[] {
      const said: string[] = [];
      trace.setGlobalTracerProvider({
        getTracer: () => ({
          startSpan: (name, options) => {
            said.push(JSON.stringify([name, options]));
            const span = trace.wrapSpanContext({
              traceId: "1".repeat(32),
              spanId: "1".repeat(16),
              traceFlags: 1,
            });
            return Object.assign(span, {
              setAttribute: (...told: unknown[]) => {
                said.push(JSON.stringify(told));
                return span;
              },
              setStatus: (told: unknown) => {
                said.push(JSON.stringify(told));
                return span;
              },
            });
          },
          startActiveSpan: () => {
            throw new Error("not used here");
          },
        }),
      });
      return said;
    }

    const submitOf = async (install: SignInInstall, document: DocRef) => ({
      document,
      parts: ["en"],
      seen: await trustedSeen(install.handle, document, ["en"]),
      comment: `${PLANT}-comment`,
    });

    /** One read of the log, as `credential` in the admin makes it. */
    async function log(
      install: SignInInstall,
      credential: Credential,
      path: readonly string[],
      search: Record<string, string> = {}
    ): Promise<Json> {
      const parts = ["activity-log", ...path];
      const query = new URLSearchParams(search).toString();
      const answer = await install.handlers.GET(
        new Request(`${ISSUER}/admin/api/${parts.join("/")}?${query}`, {
          headers: { host: HOST, ...credential },
        }),
        params(...parts)
      );
      const text = await answer.text();
      expect(answer.status, text).toBe(200);
      return JSON.parse(text) as Json;
    }

    /** What each of the plugin's filters offers `credential`. */
    async function choicesOf(install: SignInInstall, credential: Credential) {
      const { plugins } = await log(install, credential, ["filters"]);
      return Object.fromEntries(
        (
          plugins as {
            parameter: string;
            choices: { value: string; label: string }[];
          }[]
        ).map(({ parameter, choices }) => [parameter, choices])
      );
    }

    it("leaves one row that says who, through what, which tool, the inputs' names, the document and how it ended", async () => {
      const install = await boot();
      const person = await anotherPerson(install, "editor", BOTH);
      const { accessToken } = await connected(
        install,
        DRAFT_POSTS,
        person.credential
      );
      const [connection] = [...install.recorder.connections.keys()];
      const ids = await install.passes.credentialIds([String(connection)]);

      dataOf(
        await callTool(
          install.handlers,
          bearer(accessToken),
          "submit_for_review",
          await submitOf(install, install.post)
        )
      );
      dataOf(
        await callTool(
          install.handlers,
          bearer(accessToken),
          "get_review_state",
          { document: install.post }
        )
      );

      const rows = await rowsOf(install);
      expect(rows).toHaveLength(2);
      const of = (tool: string) =>
        rows.find(({ facts }) => facts.tool === tool);
      const submitted = of("submit_for_review");
      const read = of("get_review_state");
      const who = {
        actorType: "user",
        userId: person.id,
        agentName: "Chat Helper",
        door: "chat-app",
        credentialId: ids.get(String(connection)),
      };
      const about = {
        scopeKind: "collection",
        scopeSlug: "posts",
        entryId: install.post.id,
      };
      expect(submitted).toMatchObject({ ...who, action: "run" });
      expect(submitted?.facts).toEqual({
        tool: "submit_for_review",
        outcome: "done",
        level: "change",
        inputs: ["document", "parts", "seen", "comment"],
        member: about,
        requestId: expect.any(String),
        durationMs: expect.any(Number),
        credential: "ai-app-pass",
        address: "chat.example.net",
      });
      expect(read).toMatchObject({ ...who, action: "read" });
      expect(read?.facts).toMatchObject({
        tool: "get_review_state",
        outcome: "done",
        level: "read",
        inputs: ["document"],
        member: about,
      });
    });

    it("keeps nothing a caller wrote, in a row, the server's log or a trace", async () => {
      const install = await boot();
      const person = await anotherPerson(install, "editor", BOTH);
      const { accessToken } = await connected(
        install,
        DRAFT_POSTS,
        person.credential
      );
      const { key } = await keyGranting(install.handle, "plants", BOTH);
      const served = await listTools(install.handlers, bearer(accessToken));
      expect(served.length).toBeGreaterThan(0);
      const logged = listenToTheLog();
      const traces = listenToTraces();
      // Every refusal here is to have its own row, however many tools there are.
      const { limits } = install.ctx;
      if (limits === undefined) throw new Error("the plugin has no limits");
      const reserve = limits.reserve.bind(limits);
      vi.spyOn(limits, "reserve").mockImplementation(async entries =>
        entries.every(({ rule }) => rule === "endpoint-refused-calls")
          ? {
              status: "admitted",
              reservation: { id: "room", at: 0, entries: [], epochs: [] },
            }
          : reserve(entries)
      );

      /** Everything else a caller writes: headers, the message's ID, `_meta`. */
      const headers = {
        "user-agent": `${PLANT}-agent`,
        // Core's own log may name a request by it; a row and a trace never do.
        "x-request-id": CHOSEN_ID,
        traceparent: `${PLANT}-parent`,
        tracestate: `${PLANT}=1`,
        baggage: `${PLANT}=1`,
      };
      const calls = (name: string, inputs: unknown) => ({
        ...callOf(`${PLANT}-id`, name, inputs),
        params: {
          name,
          arguments: inputs,
          _meta: {
            traceparent: `${PLANT}-parent`,
            tracestate: `${PLANT}=1`,
            baggage: `${PLANT}=1`,
            [`${PLANT}.example/note`]: PLANT,
          },
        },
      });
      const callsOf = ({ inputSchema }: ListedTool) => {
        const inputs = planted((inputSchema ?? {}) as Json) as Json[];
        return [
          ...inputs,
          { ...inputs[0], [`${PLANT}_name`]: `${PLANT}-value` },
        ];
      };
      let sent = 0;
      for (const credential of [bearer(accessToken), bearer(key)]) {
        const ask = async (name: string, inputs: unknown) => {
          await send(
            install,
            { ...headers, ...credential },
            calls(name, inputs)
          );
          sent += 1;
        };
        await install.handlers
          .POST(
            post(
              {
                jsonrpc: "2.0",
                id: `${PLANT}-open`,
                method: "initialize",
                params: {
                  protocolVersion: "2025-11-25",
                  capabilities: {},
                  clientInfo: { name: `${PLANT}-app`, version: PLANT },
                },
              },
              { ...headers, ...credential }
            ),
            params("mcp")
          )
          .then(response => response.text());
        for (const tool of served) {
          for (const inputs of callsOf(tool)) await ask(tool.name, inputs);
        }
        await ask(`${PLANT}_tool`, { [PLANT]: PLANT });
        // A collection that is there, and an entry that isn't.
        await ask("get_review_state", {
          document: { collection: "posts", id: `${PLANT}-entry` },
        });
        // One that is taken, with a comment only its reviewer reads.
        const document = await draft(install.handle, "posts");
        await ask("submit_for_review", await submitOf(install, document));
      }

      const rows = await rowsOf(install);
      expect(rows).toHaveLength(sent);
      const kept = await everythingKept(install, [...logged, ...traces]);
      expect(kept).not.toContain(PLANT);
      expect(kept).not.toContain(String(PLANTED_NUMBER));
      expect(JSON.stringify([rows, traces])).not.toContain(CHOSEN_ID);
      for (const secret of [accessToken, key]) {
        expect(kept).not.toContain(secret);
      }

      // The controls: the tools were traced, each was reached with what was
      // planted (the library didn't refuse it all), what is there is named, and
      // what isn't a tool's input is counted.
      expect(traces.join("\n")).toContain("submit_for_review");
      const of = (name: string) =>
        rows.filter(row => row.facts.tool === name).map(({ facts }) => facts);
      for (const { name, inputSchema } of served) {
        expect(
          of(name).some(
            ({ reason, inputs, outcome }) =>
              reason !== "VALIDATION_ERROR" &&
              (outcome === "done" || inputs !== undefined)
          ),
          `${name} was never reached`
        ).toBe(true);
        const declared = Object.keys(
          ((inputSchema ?? {}) as Json).properties ?? {}
        ).sort();
        const made = of(name).filter(({ otherInputs }) => otherInputs === 1);
        expect(made, name).toHaveLength(2);
        for (const { inputs = [] } of made) {
          expect([...(inputs as string[])].sort(), name).toEqual(declared);
        }
      }
      expect(of("get_review_state")).toContainEqual(
        expect.objectContaining({
          reason: "NOT_FOUND",
          member: { scopeKind: "collection", scopeSlug: "posts" },
        })
      );
      expect(
        of("submit_for_review").filter(({ outcome }) => outcome === "done")
      ).toHaveLength(2);
    });

    it("names an app no row can name as an agent, and offers no such name", async () => {
      const secret = `Helper nx_live_${"0a1b2c3d".repeat(3)}_${"x".repeat(43)}`;
      const install = await boot({
        fetchDocument: async () => ({
          outcome: "answered",
          status: 200,
          contentType: "application/json",
          cacheControl: null,
          body: JSON.stringify({ ...APP_DOCUMENT, client_name: secret }),
        }),
      });
      const { accessToken } = await connected(install, DRAFT_POSTS);
      await send(
        install,
        bearer(accessToken),
        callOf(1, "get_initial_context")
      );
      const rows = await rowsOf(install);
      expect(rows).toMatchObject([{ agentName: "an agent" }]);
      expect(JSON.stringify(rows)).not.toContain("nx_live_");
      const offered = await choicesOf(install, install.owner);
      expect(offered[BY_APP]).toEqual([]);
      expect(offered[BY_CONNECTION]).toHaveLength(1);
    });

    it("records a refused call with its code and the request ID its caller was given", async () => {
      const install = await boot();
      const person = await anotherPerson(install, "editor", BOTH);
      const { accessToken } = await connected(
        install,
        { level: "read", collections: ["posts"] },
        person.credential
      );
      const credential = bearer(accessToken);

      const refused = refusalOf(
        await callTool(
          install.handlers,
          credential,
          "submit_for_review",
          await submitOf(install, install.post)
        )
      );
      // Refused by the protocol library: an input no tool takes, and no tool.
      const odd = await send(
        install,
        credential,
        callOf(2, "get_workflow", { collection: "posts", overrideAccess: true })
      );
      const none = await send(install, credential, callOf(3, `${PLANT}_tool`));

      const rows = await rowsOf(install);
      expect(rows).toHaveLength(3);
      const by = (reason: string) => {
        const row = rows.find(({ facts }) => facts.reason === reason);
        return { action: row?.action, ...row?.facts };
      };
      expect(refused.code).toBe("FORBIDDEN");
      expect(by("FORBIDDEN")).toMatchObject({
        action: "run",
        tool: "submit_for_review",
        outcome: "refused",
        requestId: refused.requestId,
        member: { entryId: install.post.id },
      });
      expect(by("VALIDATION_ERROR")).toMatchObject({
        action: "read",
        tool: "get_workflow",
        outcome: "refused",
        inputs: ["collection"],
        otherInputs: 1,
        requestId: odd.response.headers.get("x-request-id"),
      });
      expect(by("NOT_FOUND")).toMatchObject({
        action: "read",
        outcome: "refused",
        requestId: none.response.headers.get("x-request-id"),
      });
      expect(by("NOT_FOUND")).not.toHaveProperty("tool");
      expect(JSON.stringify(rows)).not.toContain(PLANT);
    });

    it("names a key by itself, as an agent's, and a signed-in person by theirs", async () => {
      const install = await boot();
      const plain = await keyGranting(install.handle, "plain", ["read-posts"]);
      const marked = await keyGranting(
        install.handle,
        "marked",
        ["read-posts"],
        { forAgent: true }
      );
      for (const { key } of [plain, marked]) {
        await send(install, bearer(key), callOf(1, "get_initial_context"));
      }
      // A browser's session is taken from a page of the site itself alone.
      const inBrowser = await install.handlers.POST(
        new Request(`${ISSUER}/admin/api/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-11-25",
            host: HOST,
            ...install.owner,
          },
          body: JSON.stringify(callOf(1, "get_initial_context")),
        }),
        params("mcp")
      );
      expect(inBrowser.status).toBe(200);
      await inBrowser.text();

      const rows = await rowsOf(install);
      const agent = { agentName: "an agent", door: "chat-app", action: "read" };
      expect(rows).toHaveLength(3);
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ...agent,
            actorType: "apiKey",
            userId: plain.id,
            credentialId: plain.id,
            facts: expect.objectContaining({ credential: "api-key" }),
          }),
          expect.objectContaining({
            ...agent,
            actorType: "apiKey",
            userId: marked.id,
            credentialId: marked.id,
            facts: expect.objectContaining({ credential: "agent-key" }),
          }),
          expect.objectContaining({
            ...agent,
            actorType: "user",
            userId: install.ownerId,
            credentialId: null,
          }),
        ])
      );
    });

    it("tells a request the limits refuse whole by tool, once a minute for each, with how many calls", async () => {
      const install = await boot();
      const { key } = await keyGranting(install.handle, "many", BOTH);
      const { limits } = install.ctx;
      if (limits === undefined) throw new Error("the plugin has no limits");
      // No room for any call; the refusals' own records are counted for real.
      const real = limits.reserve.bind(limits);
      let away = false;
      vi.spyOn(limits, "reserve").mockImplementation(async entries => {
        if (entries.every(({ rule }) => rule !== "endpoint-reads")) {
          return away ? { status: "unavailable" } : real(entries);
        }
        return {
          status: "refused",
          refusedBy: ["endpoint-reads"],
          retryAfterMs: 1_000,
          entries: [],
        };
      });
      const ask = () =>
        send(install, bearer(key), [
          callOf(1, "get_workflow", { collection: "posts" }),
          callOf(2, "get_workflow", { single: "homepage" }),
          callOf(3, "get_review_state", { document: install.post }),
        ]);
      const { response, text } = await ask();
      expect(text).toContain("RATE_LIMITED");
      // However often it asks again in that minute, there is nothing more.
      for (let i = 0; i < 10; i += 1) await ask();
      away = true;
      await ask();

      const rows = (await rowsOf(install)).map(({ facts }) => facts);
      const limited = {
        outcome: "refused",
        reason: "RATE_LIMITED",
        requestId: response.headers.get("x-request-id"),
      };
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ...limited,
            tool: "get_workflow",
            calls: 2,
            inputs: ["collection", "single"],
          }),
          expect.objectContaining({ ...limited, tool: "get_review_state" }),
        ])
      );
    });

    it("keeps 30 refused calls of a credential in a minute, and every call that changed something", async () => {
      const install = await boot();
      const { key } = await keyGranting(install.handle, "loop", BOTH);
      const other = await keyGranting(install.handle, "calm", BOTH);
      const bad = Array.from({ length: 50 }, (_, i) =>
        callOf(i + 1, "submit_for_review", {})
      );
      await send(install, bearer(key), bad);
      await send(
        install,
        bearer(other.key),
        callOf(1, "submit_for_review", {})
      );
      dataOf(
        await callTool(
          install.handlers,
          bearer(key),
          "submit_for_review",
          await submitOf(install, install.post)
        )
      );
      const rows = await rowsOf(install);
      const ended = (outcome: string, credentialId?: string) =>
        rows.filter(
          row =>
            row.facts.outcome === outcome &&
            (credentialId === undefined || row.credentialId === credentialId)
        ).length;
      expect(ended("refused", other.id)).toBe(1);
      expect(ended("refused")).toBe(31);
      expect(ended("done")).toBe(1);
    });

    it("keeps no row of a caller without a credential that is good here", async () => {
      const install = await boot();
      const { accessToken, refreshToken } = await connected(
        install,
        DRAFT_POSTS
      );
      await install.passes.revoke(refreshToken);
      const before = await install.handle.adapter.select("activity_log");
      for (const credential of [
        {},
        bearer("nx_live_nothing"),
        bearer("no.such.token"),
        bearer(accessToken),
      ]) {
        for (let i = 0; i < 3; i += 1) {
          const { response } = await send(
            install,
            credential,
            callOf(1, "get_initial_context")
          );
          expect(response.status).toBe(401);
        }
      }
      expect(await install.handle.adapter.select("activity_log")).toHaveLength(
        before.length
      );
    });

    it("answers a call whose row can't be written, or isn't in time, as it would have", async () => {
      const install = await boot();
      const { key } = await keyGranting(install.handle, "lost", ["read-posts"]);
      const log = install.handle.getService(
        "activityLogService"
      ) as unknown as { logActivityOrThrow: (row: unknown) => Promise<void> };
      const logged = listenToTheLog();
      const write = vi.spyOn(log, "logActivityOrThrow");
      const ask = () =>
        callTool(install.handlers, bearer(key), "get_workflow", {
          collection: "posts",
        });

      write.mockRejectedValueOnce(new Error(`${PLANT}: no room`));
      expect(dataOf(await ask())).toMatchObject({
        workflow: { slug: "editorial" },
      });
      write.mockReturnValueOnce(new Promise<void>(() => undefined));
      const began = performance.now();
      expect(dataOf(await ask())).toMatchObject({
        workflow: { slug: "editorial" },
      });
      expect(performance.now() - began).toBeLessThan(10_000);

      expect(write).toHaveBeenCalledTimes(2);
      expect(await rowsOf(install)).toEqual([]);
      const said = logged.join("\n");
      expect(said).toContain("tool-call-activity-failed");
      expect(said).not.toContain(PLANT);
    });

    describe("in the Activity log", () => {
      /** The tools the log shows `credential` calls of. */
      const toolsShown = async (
        install: SignInInstall,
        credential: Credential,
        search: Record<string, string>
      ) =>
        ((await log(install, credential, [], search)).items as Json[])
          .flatMap(({ facts }) => (facts as Json | undefined)?.tool ?? [])
          .sort();

      it("is narrowed to one app and to one connection, each reader offered what is theirs", async () => {
        const install = await boot();
        const holding = [...BOTH, "read-activity-log", "read-settings"];
        const one = await anotherPerson(install, "one", holding);
        const two = await anotherPerson(install, "two", holding);
        const calls = [
          [one, "get_workflow"],
          [two, "get_review_state"],
        ] as const;
        for (const [person, tool] of calls) {
          const { accessToken } = await connected(
            install,
            DRAFT_POSTS,
            person.credential
          );
          await send(
            install,
            bearer(accessToken),
            callOf(1, tool, {
              ...(tool === "get_workflow"
                ? { collection: "posts" }
                : { document: install.post }),
            })
          );
        }
        // Through no connection, so neither filter may show it.
        const { key } = await keyGranting(install.handle, "other", BOTH);
        await send(install, bearer(key), callOf(1, "get_initial_context"));

        const all = await choicesOf(install, install.owner);
        expect(all[BY_APP]).toEqual([
          { value: "Chat Helper", label: "Chat Helper" },
        ]);
        expect(all[BY_CONNECTION]).toHaveLength(2);
        const own = await choicesOf(install, one.credential);
        expect(own[BY_CONNECTION]).toHaveLength(1);
        const [theirs] = own[BY_CONNECTION] ?? [];
        expect(theirs?.label).toContain("Chat Helper (chat.example.net), ");

        expect(
          await toolsShown(install, install.owner, { [BY_APP]: "Chat Helper" })
        ).toEqual(["get_review_state", "get_workflow"]);
        expect(
          await toolsShown(install, install.owner, {
            [BY_CONNECTION]: String(theirs?.value),
          })
        ).toEqual(["get_workflow"]);
      });

      it("names a call's document as far as its reader may read it, and never leaves the call out", async () => {
        const install = await boot();
        const letter = await draft(install.handle, "letters");
        const { key } = await keyGranting(install.handle, "about", BOTH);
        const about = async (name: string, inputs: Json) => {
          await send(install, bearer(key), callOf(1, name, inputs));
        };
        const nothing = "00000000-0000-7000-8000-000000000000";
        await about("get_review_state", { document: install.post });
        await about("get_review_state", { document: letter });
        await about("get_review_state", {
          document: { collection: "letters", id: nothing },
        });
        await about("get_review_state", {
          document: { collection: "nowhere", id: nothing },
        });
        await about("get_workflow", { collection: "letters" });
        await about("get_workflow", { single: "homepage" });
        const reader = await anotherPerson(install, "reader", [
          "read-posts",
          "read-activity-log",
          "read-settings",
        ]);
        const NO_DOCUMENT = "no document";
        const said = (kind?: string, slug?: string, entryId = "no entry") =>
          `${kind} ${slug} ${entryId}`;
        const membersShown = async (credential: Credential) =>
          ((await log(install, credential, [])).items as Json[])
            .flatMap(({ facts }) => {
              const { tool, member } = (facts ?? {}) as {
                tool?: string;
                member?: Record<string, string>;
              };
              if (tool === undefined) return [];
              return member === undefined
                ? [NO_DOCUMENT]
                : [said(member.scopeKind, member.scopeSlug, member.entryId)];
            })
            .sort();
        const posts = said("collection", "posts", install.post.id);

        expect(await membersShown(install.owner)).toEqual(
          [
            posts,
            said("collection", "letters", letter.id),
            said("collection", "letters"),
            NO_DOCUMENT,
            said("collection", "letters"),
            said("single", "homepage"),
          ].sort()
        );
        // One that is there, one that isn't, a collection the site hasn't got,
        // and a collection and a Single alone: all the same to this reader.
        expect(await membersShown(reader.credential)).toEqual(
          [posts, ...Array.from({ length: 5 }, () => NO_DOCUMENT)].sort()
        );
      });
    });

    it("counts as a read or as a change as the endpoint counts it", async () => {
      const install = await boot();
      const { key } = await keyGranting(install.handle, "kinds", BOTH);
      const served = await listTools(install.handlers, bearer(key));
      for (const { name } of served) {
        await send(install, bearer(key), callOf(1, name));
      }
      const rows = await rowsOf(install);
      expect(
        Object.fromEntries(
          rows.map(({ action, facts }) => [facts.tool, action])
        )
      ).toEqual(
        Object.fromEntries(
          served.map(({ name }) => [
            name,
            CHANGING_TOOLS.has(name) ? "run" : "read",
          ])
        )
      );
    });
  }
);
