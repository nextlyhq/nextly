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

const callOf = (id: number, name: unknown, args: unknown = {}) => ({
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

/** Every value of `schema`'s kind that names nothing here, one for each input. */
function planted(schema: Json, root: Json = schema): unknown {
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.split("/").at(-1) ?? "";
    const known = (root.$defs ?? root.definitions) as Json;
    return planted(known[name] as Json, root);
  }
  const several = (schema.anyOf ?? schema.oneOf) as Json[] | undefined;
  if (several !== undefined) {
    return planted(several[0] ?? {}, root);
  }
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case "object":
      return Object.fromEntries(
        Object.entries((schema.properties ?? {}) as Json).map(([key, each]) => [
          key,
          planted(each as Json, root),
        ])
      );
    case "array":
      return [planted((schema.items ?? {}) as Json, root)];
    case "integer":
    case "number":
      return PLANTED_NUMBER;
    case "boolean":
      return true;
    default:
      return `${PLANT}-text`;
  }
}

describe.each(getConfiguredTestDialects())(
  "every call at the endpoint (%s)",
  dialect => {
    afterEach(async () => {
      vi.restoreAllMocks();
      await endInstall();
    });

    async function boot(): Promise<SignInInstall & { post: DocRef }> {
      const install = await bootSignIn(dialect, {}, ISSUER, {
        content: {
          localization: { locales: ["en", "es"], defaultLocale: "en" },
          collections: reviewCollections,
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
          keep(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
          return true;
        });
      }
      return said;
    }

    const submitOf = async (install: SignInInstall, document: DocRef) => ({
      document,
      parts: ["en"],
      seen: await trustedSeen(install.handle, document, ["en"]),
      comment: `${PLANT}-comment`,
    });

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
      const of = (tool: string) => rows.find(({ facts }) => facts.tool === tool);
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

    it("keeps no value of any input of any tool, in a row or in the server's log", async () => {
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

      /** Every input with a value that names nothing; the same with one made up. */
      const callsOf = ({ inputSchema }: ListedTool) => {
        const inputs = planted((inputSchema ?? {}) as Json) as Json;
        return [inputs, { ...inputs, [`${PLANT}_name`]: `${PLANT}-value` }];
      };
      let sent = 0;
      for (const credential of [bearer(accessToken), bearer(key)]) {
        for (const tool of served) {
          for (const args of callsOf(tool)) {
            await send(install, credential, callOf(1, tool.name, args));
            sent += 1;
          }
        }
        // And one that is taken, with a comment nobody else may read.
        const document = await draft(install.handle, "posts");
        dataOf(
          await callTool(
            install.handlers,
            credential,
            "submit_for_review",
            await submitOf(install, document)
          )
        );
        sent += 1;
      }

      const rows = await rowsOf(install);
      expect(rows).toHaveLength(sent);
      const kept = await everythingKept(install, logged);
      expect(kept).not.toContain(PLANT);
      expect(kept).not.toContain(String(PLANTED_NUMBER));
      for (const secret of [accessToken, key]) {
        expect(kept).not.toContain(secret);
      }
      // The control: the declared names are there, and the made-up one counted.
      for (const { name, inputSchema } of served) {
        const declared = Object.keys(
          ((inputSchema ?? {}) as Json).properties ?? {}
        );
        const own = rows.filter(row => row.facts.tool === name);
        const made = own.filter(row => row.facts.otherInputs === 1);
        expect(made, name).toHaveLength(2);
        for (const { facts } of made) {
          expect([...((facts.inputs ?? []) as string[])].sort(), name).toEqual(
            declared.sort()
          );
        }
      }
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
      await send(install, install.owner, callOf(1, "get_initial_context"));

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

    it("tells a request the limits refuse whole by tool, with how many calls, and runs none", async () => {
      const install = await boot();
      const { key } = await keyGranting(install.handle, "many", BOTH);
      const { limits } = install.ctx;
      if (limits === undefined) throw new Error("the plugin has no limits");
      vi.spyOn(limits, "reserve").mockResolvedValue({
        status: "refused",
        refusedBy: ["endpoint-reads"],
        retryAfterMs: 1_000,
        entries: [],
      });
      const { response, text } = await send(install, bearer(key), [
        callOf(1, "get_workflow", { collection: "posts" }),
        callOf(2, "get_workflow", { single: "homepage" }),
        callOf(3, "get_review_state", { document: install.post }),
      ]);
      expect(text).toContain("RATE_LIMITED");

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
      expect(
        await install.handle.adapter.select("activity_log")
      ).toHaveLength(before.length);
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

        const offeredTo = async (credential: Credential) => {
          const { plugins } = await log(install, credential, ["filters"]);
          return Object.fromEntries(
            (
              plugins as {
                parameter: string;
                choices: { value: string; label: string }[];
              }[]
            ).map(({ parameter, choices }) => [parameter, choices])
          );
        };
        const all = await offeredTo(install.owner);
        expect(all[BY_APP]).toEqual([
          { value: "Chat Helper", label: "Chat Helper" },
        ]);
        expect(all[BY_CONNECTION]).toHaveLength(2);
        const own = await offeredTo(one.credential);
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

      it("shows a call about an entry only to who may read the entry too", async () => {
        const install = await boot();
        const letter = await draft(install.handle, "letters");
        const { key } = await keyGranting(install.handle, "letters", BOTH);
        for (const document of [install.post, letter]) {
          await send(
            install,
            bearer(key),
            callOf(1, "get_review_state", { document })
          );
        }
        const reader = await anotherPerson(install, "reader", [
          "read-posts",
          "read-activity-log",
          "read-settings",
        ]);
        const slugs = async (credential: Credential) =>
          ((await log(install, credential, [])).items as Json[]).flatMap(
            ({ facts }) => {
              const { member } = (facts ?? {}) as { member?: Json };
              return member === undefined ? [] : [member.scopeSlug];
            }
          );
        expect((await slugs(install.owner)).sort()).toEqual([
          "letters",
          "posts",
        ]);
        expect(await slugs(reader.credential)).toEqual(["posts"]);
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
