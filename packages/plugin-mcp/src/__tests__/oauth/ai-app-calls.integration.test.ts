/**
 * An AI app calling the endpoint's tools with its own pass, on every configured
 * dialect: each call is made as the person who allowed it, held to the least of
 * what they may do now, what they allowed and the site's AI access now, and the
 * pass is asked again before each one.
 *
 * The plausible broken door: one that asks once for a request, so a batch goes
 * on after its connection ended; one that calls as the person whole, or as
 * whoever's cookie came along; one that says of a thing outside the connection
 * that it is there; and one tool that forgot to ask.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readableContent, type AuthUser } from "@nextlyhq/plugin-sdk";
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { signAccessToken } from "nextly/auth";
import {
  defineCollection,
  defineSingle,
  defineWorkflow,
  text,
} from "nextly/config";
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectionRecorder } from "../../connections/recorder";
import {
  bearer,
  callTool,
  dataOf,
  draft,
  editorial,
  keyGranting,
  listTools,
  params,
  permissionId,
  post,
  refusalOf,
  reviewCollections,
  saveIn,
  trustedAssign,
  trustedPart,
  trustedSeen,
  type DocRef,
  type PartState,
  type RpcBody,
} from "../helpers";
import { scratchDatabase, siteAt, type KeptSite } from "../scratch-database";

import {
  anotherPerson,
  bootSignIn,
  connected,
  endInstall,
  HOST,
  ISSUER,
  siteLetsConnect,
  siteOpens,
  type Credential,
  type SignInInstall,
} from "./sign-in-install";

/** Reading and writing drafts in the posts, and nowhere else. */
const DRAFT_POSTS = { level: "draft", collections: ["posts"] };
const READ_POSTS = { level: "read", collections: ["posts"] };
/** What a person needs to read and submit both collections. */
const BOTH = ["read-posts", "update-posts", "read-letters", "update-letters"];

/** What a 401 here says: where to sign in, and what may be asked for. */
const CHALLENGE = `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/admin/api/mcp", scope="read drafts"`;

/** A title only the letters hold, so any answer that has it came from them. */
const SEALED = "Sealed letter";

interface Install extends SignInInstall {
  readonly post: DocRef;
  readonly letter: DocRef;
}

/** Everything a refusal says but the id of the request it answers. */
function wordsOf(body: RpcBody): Record<string, unknown> {
  const { requestId, ...rest } = refusalOf(body);
  expect(requestId).toEqual(expect.any(String));
  return rest;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The answers in a body, by the id of the message each answers. */
async function answersOf(response: Response): Promise<Map<number, RpcBody>> {
  const text = await response.text();
  const bodies = /^data: /m.test(text)
    ? [...text.matchAll(/^data: (\{.*)$/gm)].map(match => match[1] ?? "")
    : [text];
  return new Map(
    bodies
      .flatMap(body => JSON.parse(body) as (RpcBody & { id: number })[])
      .map(body => [body.id, body])
  );
}

const callOf = (id: number, name: string, args: object = {}) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

/** One request to the endpoint holding `messages`, all at once. */
const sendAll = (
  install: SignInInstall,
  credential: Credential,
  messages: readonly object[]
) =>
  install.handlers.POST(
    post(messages, { "mcp-protocol-version": "2025-11-25", ...credential }),
    params("mcp")
  );

describe.each(getConfiguredTestDialects())(
  "an AI app's calls (%s)",
  dialect => {
    const after: (() => Promise<void> | void)[] = [];

    afterEach(async () => {
      await endInstall();
      for (const undo of after.splice(0).reverse()) await undo();
    });

    /** A database no other test sees, reached by at most `connections` at once. */
    async function ownDatabase(connections?: number): Promise<KeptSite> {
      const basePath = mkdtempSync(join(tmpdir(), "mcp-calls-"));
      after.push(() => rmSync(basePath, { recursive: true, force: true }));
      const database = await scratchDatabase(dialect, basePath);
      after.push(database.drop);
      return siteAt(dialect, database.url, basePath, connections);
    }

    /** A site with a post and a letter under review, and sign-in on. */
    async function boot(
      more: typeof reviewCollections = [],
      {
        kept,
        singles = [],
      }: { kept?: KeptSite; singles?: ReturnType<typeof defineSingle>[] } = {}
    ): Promise<Install> {
      const install = await bootSignIn(dialect, {}, ISSUER, {
        content: {
          localization: { locales: ["en", "es"], defaultLocale: "en" },
          collections: [...reviewCollections, ...more],
          singles,
        },
        ...(kept === undefined ? {} : { kept }),
      });
      const { handle } = install;
      const letter = await handle.nextly.create({
        collection: "letters",
        data: { title: SEALED },
      });
      return {
        ...install,
        post: await draft(handle, "posts"),
        letter: { collection: "letters", id: String(letter.item?.id) },
      };
    }

    /** An app a person allowed `ceiling`, as it authenticates. */
    async function app(
      install: SignInInstall,
      ceiling: Record<string, unknown>,
      person?: Credential
    ): Promise<Credential> {
      const { accessToken } = await connected(install, ceiling, person);
      return bearer(accessToken);
    }

    /** What an app is told it may read. */
    async function entitiesOf(install: SignInInstall, credential: Credential) {
      const { entities } = dataOf(
        await callTool<{ entities: { slug: string }[] }>(
          install.handlers,
          credential,
          "get_initial_context",
          {}
        )
      );
      return entities.map(({ slug }) => slug).sort();
    }

    /** A submit of the English part of `document`, as it stands now. */
    async function submitOf(install: SignInInstall, document: DocRef) {
      return {
        document,
        parts: ["en"],
        seen: await trustedSeen(install.handle, document, ["en"]),
        comment: "Ready for legal",
      };
    }

    const stageOf = async (install: SignInInstall, document: DocRef) =>
      (await trustedPart(install.handle, document, "en"))?.stage;

    /**
     * Have the connection end, for real, just before the door is asked about it
     * for the `at`th time from now. Answers how often it was asked.
     */
    function endBefore(install: SignInInstall, at: number): () => number {
      let asked = 0;
      install.recorder.stands = async (ctx, connectionId) => {
        asked += 1;
        if (asked === at) {
          await connectionRecorder.ended(ctx, connectionId, "revoked");
        }
        return connectionRecorder.stands(ctx, connectionId);
      };
      return () => asked;
    }

    it("are held to the connection where the person may do more, and what is outside it is answered as what isn't there", async () => {
      const install = await boot();
      const { handlers, letter } = install;
      const person = await anotherPerson(install, "editor", BOTH);
      const credential = await app(install, DRAFT_POSTS, person.credential);

      expect(await entitiesOf(install, credential)).toEqual(["posts"]);
      // A staff cookie sent along, of somebody who may do everything, adds nothing.
      expect(
        await entitiesOf(install, { ...install.owner, ...credential })
      ).toEqual(["posts"]);

      const ask = async (name: string, args: Record<string, unknown>) =>
        wordsOf(await callTool(handlers, credential, name, args));
      // What isn't there: a post, which the app could read, and a collection.
      const id = "00000000-0000-7000-8000-000000000000";
      const missing = [
        { collection: "posts", id },
        { collection: "nope", id },
      ];
      const unread = await ask("get_review_state", { document: letter });
      expect(unread.code).toBe("NOT_FOUND");
      for (const document of missing) {
        expect(await ask("get_review_state", { document })).toEqual(unread);
      }
      expect(await ask("get_workflow", { collection: "letters" })).toEqual(
        await ask("get_workflow", { collection: "nope" })
      );
      const submit = await submitOf(install, letter);
      const outside = await ask("submit_for_review", submit);
      expect(outside.code).toBe("NOT_FOUND");
      for (const document of missing) {
        expect(await ask("submit_for_review", { ...submit, document })).toEqual(
          outside
        );
      }
      expect(await stageOf(install, letter)).toBe("writing");

      // The control: the person may do all of it, and the app may in the posts.
      const user = { id: person.id, email: "" } as AuthUser;
      const own = await readableContent({ user });
      expect(own.entities.map(({ slug }) => slug).sort()).toEqual([
        "letters",
        "posts",
      ]);
      const inside = await callTool(handlers, credential, "get_workflow", {
        collection: "posts",
      });
      expect(dataOf(inside)).toMatchObject({ workflow: { slug: "editorial" } });
    });

    it("are held to the person where they may do less than the connection allows, from the next call on", async () => {
      const install = await boot();
      const person = await anotherPerson(install, "editor", BOTH);
      const credential = await app(
        install,
        { level: "draft", collections: ["letters", "posts"] },
        person.credential
      );
      expect(await entitiesOf(install, credential)).toEqual([
        "letters",
        "posts",
      ]);

      // Their role keeps standing and holds less: the connection isn't over.
      const { handle } = install;
      const [role] = await handle.adapter.select<{ id: string }>("roles", {
        columns: ["id"],
        where: { and: [{ column: "slug", op: "=", value: "role-of-editor" }] },
      });
      const { roles } = handle.nextly as unknown as {
        roles: {
          setPermissions(a: {
            roleId: string;
            permissionIds: string[];
          }): Promise<unknown>;
        };
      };
      await roles.setPermissions({
        roleId: String(role?.id),
        permissionIds: [await permissionId(handle, "read-posts")],
      });

      expect(await entitiesOf(install, credential)).toEqual(["posts"]);
      const refused = refusalOf(
        await callTool(
          install.handlers,
          credential,
          "submit_for_review",
          await submitOf(install, install.post)
        )
      );
      expect(refused.code).toBe("FORBIDDEN");
      expect(await stageOf(install, install.post)).toBe("writing");
    });

    it("write only where the person allowed drafts and the site does, and are recorded as the person's", async () => {
      const install = await boot();
      const { handlers, handle } = install;
      const person = await anotherPerson(install, "editor", BOTH);
      const reader = await app(install, READ_POSTS, person.credential);
      const writer = await app(install, DRAFT_POSTS, person.credential);
      const submit = await submitOf(install, install.post);
      const submitAs = (credential: Credential) =>
        callTool(handlers, credential, "submit_for_review", submit);

      expect(refusalOf(await submitAs(reader)).code).toBe("FORBIDDEN");
      await siteOpens(install, "drafts", "read-only");
      expect(refusalOf(await submitAs(writer)).code).toBe("FORBIDDEN");
      expect(await stageOf(install, install.post)).toBe("writing");

      // The control: the same call, once the site allows it again.
      await siteOpens(install, "read-only", "drafts");
      expect(dataOf(await submitAs(writer))).toMatchObject({ step: "send" });
      const moved = await trustedPart(handle, install.post, "en");
      expect(moved?.stage).toBe("legal");
      expect(moved?.lastMove?.actor).toMatchObject({
        kind: "person",
        id: person.id,
      });
      // An app gives no approval, whatever its person holds.
      const review = dataOf(
        await callTool<{ parts: PartState[] }>(
          handlers,
          await app(install, DRAFT_POSTS),
          "get_review_state",
          { document: install.post }
        )
      );
      const clear = review.parts
        .find(part => part.part === "en")
        ?.steps.find(step => step.name === "clear");
      expect(clear).toMatchObject({ mayTake: false });
    });

    it("read what waits for the person in the connection alone", async () => {
      const install = await boot();
      const { handle, handlers } = install;
      const person = await anotherPerson(install, "editor", BOTH);
      for (const document of [install.post, install.letter]) {
        await trustedAssign(handle, document, "en", person.id);
      }
      const waitingFor = async (collections: string[]) => {
        const { items, meta } = dataOf(
          await callTool<{
            items: { document: DocRef }[];
            meta: { total: number };
          }>(
            handlers,
            await app(
              install,
              { level: "draft", collections },
              person.credential
            ),
            "list_waiting_for_review",
            {}
          )
        );
        const documents = items.map(({ document }) => document.collection);
        return { documents: documents.sort(), total: meta.total };
      };
      // The count tells no more than the list: a letter waits too.
      expect(await waitingFor(["posts"])).toEqual({
        documents: ["posts"],
        total: 1,
      });
      expect(await waitingFor(["letters", "posts"])).toEqual({
        documents: ["letters", "posts"],
        total: 2,
      });
    });

    it("name nobody who works on the site, in any answer about a review", async () => {
      const install = await boot();
      const { handle, handlers } = install;
      const person = await anotherPerson(install, "editor", BOTH);
      const credential = await app(install, DRAFT_POSTS, person.credential);
      await trustedAssign(handle, install.post, "en", person.id);
      const answers = [
        await callTool(handlers, credential, "get_review_state", {
          document: install.post,
        }),
        await callTool(handlers, credential, "list_waiting_for_review", {}),
        await callTool(
          handlers,
          credential,
          "submit_for_review",
          await submitOf(install, install.post)
        ),
        // Moved by the person now, and waiting for whoever may clear it.
        await callTool(handlers, credential, "get_review_state", {
          document: install.post,
        }),
      ];
      const roles = await handle.adapter.select<{ id: string; name: string }>(
        "roles",
        { columns: ["id", "name"] }
      );
      const who = [
        person.id,
        install.ownerId,
        ...roles.flatMap(role => [role.id, role.name]),
        // As a value of its own: a label may hold a role's name in its words.
      ].map(one => JSON.stringify(one));
      for (const answer of answers) {
        const said = JSON.stringify(dataOf(answer));
        for (const one of who) expect(said).not.toContain(one);
      }
      // The control: the service itself names them, to whoever may read it.
      const trusted = JSON.stringify(
        await handle.nextly.workflows.reviewState({ document: install.post })
      );
      expect(trusted).toContain(person.id);
      const named = roles.some(({ name }) =>
        trusted.includes(JSON.stringify(name))
      );
      expect(named).toBe(true);
    });

    it("reach a Single of the connection, and tell of any other as of one that isn't there, its table unread", async () => {
      const single = (slug: string) =>
        defineSingle({
          slug,
          status: true,
          versions: { drafts: true },
          workflow: editorial,
          fields: [text({ name: "title" })],
        });
      const install = await boot([], {
        kept: await ownDatabase(),
        singles: [single("homepage"), single("imprint")],
      });
      const { handle, handlers } = install;
      for (const slug of ["homepage", "imprint"]) {
        await handle.nextly.updateSingle({
          slug: slug as never,
          data: { title: SEALED, _overwrite: true },
        } as never);
      }
      const credential = await app(install, {
        level: "draft",
        collections: ["homepage"],
      });
      expect(await entitiesOf(install, credential)).toEqual(["homepage"]);

      const stateOf = async (slug: string) => {
        const { parts } = await handle.nextly.workflows.reviewState({
          document: { single: slug },
        });
        return parts.find(({ part }) => part === null);
      };
      const submit = async (slug: string, seenOf: string) => {
        const seen = await stateOf(seenOf);
        return callTool(handlers, credential, "submit_for_review", {
          document: { single: slug },
          parts: [null],
          seen: [
            {
              part: null,
              revision: seen?.revision ?? 0,
              version: String(seen?.version),
            },
          ],
          comment: "Ready for legal",
        });
      };
      /** What each tool says of the Single `slug`, which must be a refusal. */
      const saidOf = async (slug: string) => [
        wordsOf(
          await callTool(handlers, credential, "get_workflow", { single: slug })
        ),
        wordsOf(
          await callTool(handlers, credential, "get_review_state", {
            document: { single: slug },
          })
        ),
        wordsOf(await submit(slug, "homepage")),
      ];
      const missing = await saidOf("nope");
      expect(missing.map(({ code }) => code)).toEqual([
        "NOT_FOUND",
        "NOT_FOUND",
        "NOT_FOUND",
      ]);
      expect(await saidOf("imprint")).toEqual(missing);

      // On a database that was never migrated for it.
      const registry = handle.getService(
        "singleRegistryService"
      ) as unknown as {
        getSingleBySlug(slug: string): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getSingleBySlug("imprint"))?.tableName;
      await handle.adapter.executeQuery(
        `DROP TABLE ${String(table)}${dialect === "postgresql" ? " CASCADE" : ""}`
      );
      // The control: whoever may read it is told something else.
      await expect(stateOf("imprint")).rejects.not.toMatchObject({
        code: "NOT_FOUND",
      });
      const [workflow, , submitted] = await saidOf("imprint");
      expect([workflow, submitted]).toEqual([missing[0], missing[2]]);

      // And the one inside is read and submitted.
      expect(dataOf(await submit("homepage", "homepage"))).toMatchObject({
        step: "send",
      });
      expect((await stateOf("homepage"))?.stage).toBe("legal");
    }, 60_000);

    it("hold a super-admin to the permissions the site lists, so what has none yet is closed", async () => {
      const install = await boot();
      const credential = await app(install, {
        level: "read",
        collections: ["letters", "posts"],
      });
      expect(await entitiesOf(install, credential)).toEqual([
        "letters",
        "posts",
      ]);
      // As a collection is that was made a moment ago: there, and with no
      // permission of its own yet.
      await install.handle.adapter.delete("permissions", {
        and: [{ column: "resource", op: "=", value: "letters" }],
      });
      expect(await entitiesOf(install, credential)).toEqual(["posts"]);
      // The control: the super-admin reads it all the same.
      const user = { id: install.ownerId, email: "" } as AuthUser;
      const own = await readableContent({ user });
      expect(own.entities.map(({ slug }) => slug).sort()).toEqual([
        "letters",
        "posts",
      ]);
    });

    it("ask about the pass once for each, and once the connection ends the ones not begun do nothing", async () => {
      const install = await boot();
      const credential = await app(install, DRAFT_POSTS);
      const calls = 8;
      const begun = 3;
      // Once at the door, once for each call; it ends before the one after three.
      const asked = endBefore(install, 1 + begun + 1);
      const answers = await answersOf(
        await sendAll(
          install,
          credential,
          Array.from({ length: calls }, (_, i) =>
            callOf(i + 1, "get_initial_context")
          )
        )
      );
      expect(answers.size).toBe(calls);
      expect(asked()).toBe(1 + calls);
      const refused = [...answers.values()].filter(
        body => body.result?.isError === true
      );
      expect(refused).toHaveLength(calls - begun);
      for (const body of refused) {
        expect(wordsOf(body)).toMatchObject({ code: "AUTH_REQUIRED" });
      }
    });

    it("are made one after another in a request, so what waits as the connection ends is never begun, on two connections to the database as on many", async () => {
      let working = 0;
      let most = 0;
      const during = {
        one: async (): Promise<unknown> => undefined,
      };
      const install = await boot(
        [
          defineCollection({
            slug: "ledgers",
            access: {
              read: async () => {
                working += 1;
                most = Math.max(most, working);
                await during.one();
                await sleep(20);
                working -= 1;
                return true;
              },
            },
            fields: [text({ name: "title" })],
          }),
        ],
        { kept: await ownDatabase(2) }
      );
      const document = await draft(install.handle, "ledgers");
      const credential = await app(install, {
        level: "read",
        collections: ["ledgers"],
      });
      const reads = (count: number) =>
        Array.from({ length: count }, (_, i) =>
          callOf(i + 1, "get_review_state", { document })
        );
      /** The most times the rule was at work at once in a request of `count`. */
      const mostAtOnce = async (count: number) => {
        most = 0;
        await answersOf(await sendAll(install, credential, reads(count)));
        return most;
      };
      const alone = await mostAtOnce(1);
      expect(alone).toBeGreaterThan(0);
      expect(await mostAtOnce(6)).toBe(alone);

      // The connection ends while the first is at work: every other was asked
      // for with it, and none is begun.
      const [connection] = [...install.recorder.connections.keys()];
      during.one = async () => {
        during.one = async () => undefined;
        await connectionRecorder.ended(
          install.ctx,
          String(connection),
          "revoked"
        );
      };
      const answers = await answersOf(
        await sendAll(install, credential, reads(6))
      );
      const codes = [...answers.values()].map(body =>
        body.result?.isError === true ? refusalOf(body).code : "served"
      );
      expect(codes.filter(code => code === "served")).toHaveLength(1);
      expect(codes.filter(code => code === "AUTH_REQUIRED")).toHaveLength(5);
    }, 60_000);

    it("change nothing once the connection ended, though the request came while it stood", async () => {
      const install = await boot();
      const credential = await app(install, DRAFT_POSTS);
      const submit = await submitOf(install, install.post);
      endBefore(install, 2);
      const response = await sendAll(install, credential, [
        callOf(1, "submit_for_review", submit),
      ]);
      expect(response.status).toBe(200);
      const body = (await answersOf(response)).get(1);
      expect(body && refusalOf(body).code).toBe("AUTH_REQUIRED");
      expect(await stageOf(install, install.post)).toBe("writing");
      // And the next request isn't let in at all.
      const next = await sendAll(install, credential, [
        callOf(1, "get_initial_context"),
      ]);
      expect(next.status).toBe(401);
    });

    it("make no change that was let in once the connection ended before it was made", async () => {
      const install = await boot();
      const credential = await app(install, DRAFT_POSTS);
      const submit = await submitOf(install, install.post);
      // At the door, as the call begins, and once all it needs has been read.
      const asked = endBefore(install, 3);
      const body = (
        await answersOf(
          await sendAll(install, credential, [
            callOf(1, "submit_for_review", submit),
          ])
        )
      ).get(1);
      expect(body && refusalOf(body).code).toBe("AUTH_REQUIRED");
      expect(asked()).toBe(3);
      expect(await stageOf(install, install.post)).toBe("writing");
    });

    it("finish and answer a change that waits for the database as the connection ends, and begin none after it", async () => {
      const install = await boot();
      const credential = await app(install, DRAFT_POSTS);
      const submit = await submitOf(install, install.post);
      const [connection] = [...install.recorder.connections.keys()];
      const { adapter } = install.handle;
      const transaction = adapter.transaction.bind(adapter);
      let asked = 0;
      let ends = 0;
      install.recorder.stands = (ctx, id) => {
        asked += 1;
        return connectionRecorder.stands(ctx, id);
      };
      vi.spyOn(adapter, "transaction").mockImplementation((async (
        ...args: Parameters<typeof transaction>
      ) => {
        // The change's own transaction: asked about for the last time, and now
        // waiting for its turn, in which the connection ends.
        if (asked === 3 && ends === 0) {
          ends += 1;
          await connectionRecorder.ended(
            install.ctx,
            String(connection),
            "revoked"
          );
        }
        return transaction(...args);
      }) as typeof adapter.transaction);
      const answers = await answersOf(
        await sendAll(install, credential, [
          callOf(1, "submit_for_review", submit),
          // Its input is checked as the first one's is, so it waits behind it.
          callOf(2, "get_review_state", { document: install.post }),
        ])
      );
      expect(ends).toBe(1);
      const [first, second] = [answers.get(1), answers.get(2)];
      expect(first && dataOf(first)).toMatchObject({ step: "send" });
      expect(second && refusalOf(second).code).toBe("AUTH_REQUIRED");
      expect(await stageOf(install, install.post)).toBe("legal");
    });

    it("answer what a slow read found only while the connection stands", async () => {
      /** What the collection's read rule does the next time it is asked. */
      const rule: { during: () => Promise<unknown> } = {
        during: async () => undefined,
      };
      const install = await boot([
        defineCollection({
          slug: "ledgers",
          access: {
            read: async () => {
              await rule.during();
              return true;
            },
          },
          fields: [text({ name: "title" })],
        }),
      ]);
      const ledger = await draft(install.handle, "ledgers");
      for (const [slow, code] of [
        [2_100, "AUTH_REQUIRED"],
        [0, null],
      ] as const) {
        const credential = await app(install, {
          level: "read",
          collections: ["ledgers"],
        });
        const connection = [...install.recorder.connections.keys()].at(-1);
        let ended = false;
        rule.during = async () => {
          if (ended) return;
          ended = true;
          await connectionRecorder.ended(
            install.ctx,
            String(connection),
            "revoked"
          );
          await sleep(slow);
        };
        const body = (
          await answersOf(
            await sendAll(install, credential, [
              callOf(1, "get_review_state", { document: ledger }),
            ])
          )
        ).get(1);
        expect(ended).toBe(true);
        if (body === undefined) throw new Error("the call has no answer");
        if (code === null) expect(dataOf(body)).toHaveProperty("parts");
        else expect(refusalOf(body).code).toBe(code);
        rule.during = async () => undefined;
      }
    }, 60_000);

    it("are each judged by a rule as it answers then, also within one request", async () => {
      // A rule that answers a filter: the read of one document keeps it for its
      // request, so a second call would be judged by the first one's.
      const rule = { title: "Hello" };
      const install = await boot([
        defineCollection({
          slug: "ledgers",
          access: { read: async () => ({ title: { equals: rule.title } }) },
          fields: [text({ name: "title" })],
        }),
      ]);
      const document = await draft(install.handle, "ledgers");
      const credential = await app(install, {
        level: "read",
        collections: ["ledgers"],
      });
      let asked = 0;
      install.recorder.stands = (ctx, id) => {
        asked += 1;
        // Between the first call and the second.
        if (asked === 3) rule.title = "Another";
        return connectionRecorder.stands(ctx, id);
      };
      const answers = await answersOf(
        await sendAll(install, credential, [
          callOf(1, "get_review_state", { document }),
          callOf(2, "get_review_state", { document }),
        ])
      );
      const [first, second] = [answers.get(1), answers.get(2)];
      expect(first && dataOf(first)).toHaveProperty("parts");
      expect(second && refusalOf(second).code).toBe("NOT_FOUND");
    });

    it("read no collection closed to super-admins after a super-admin allowed it, from the next call on", async () => {
      const install = await boot();
      const credential = await app(install, {
        level: "read",
        collections: ["letters", "posts"],
      });
      expect(await entitiesOf(install, credential)).toEqual([
        "letters",
        "posts",
      ]);
      // As another server of the site stores it: this one isn't told.
      const meta = install.handle.getService("metaService") as unknown as {
        set(key: string, value: unknown): Promise<unknown>;
      };
      await meta.set("collections-closed-to-super-admin", {
        collections: ["letters"],
      });
      expect(await entitiesOf(install, credential)).toEqual(["posts"]);
      const refused = refusalOf(
        await callTool(install.handlers, credential, "get_review_state", {
          document: install.letter,
        })
      );
      expect(refused.code).toBe("NOT_FOUND");
    });

    /**
     * An app's calls after another server took a permission of its person's
     * away, where this one isn't told, or can't read whether roles changed.
     */
    async function afterAnothersChange(unread: boolean): Promise<void> {
      const install = await boot([], { kept: await ownDatabase() });
      const { handle } = install;
      const person = await anotherPerson(install, "editor", BOTH);
      const credential = await app(
        install,
        { level: "read", collections: ["letters", "posts"] },
        person.credential
      );
      expect(await entitiesOf(install, credential)).toEqual([
        "letters",
        "posts",
      ]);
      if (unread) {
        // The version of the roles can't be read from here on, once what was
        // last read of it is old enough to be asked for again.
        await handle.adapter.executeQuery("DROP TABLE nextly_rbac_epoch");
        await sleep(1_100);
      }
      // The row alone, with no word of a change: what this server kept of the
      // person's permissions still says they may.
      const gone = await handle.adapter.delete("role_permissions", {
        and: [
          {
            column: "permissionId",
            op: "=",
            value: await permissionId(handle, "read-letters"),
          },
        ],
      });
      expect(gone).toBeGreaterThan(0);
      expect(await entitiesOf(install, credential)).toEqual(["posts"]);
    }

    it("are held to a permission taken away on another server, though this one never hears of it", async () => {
      await afterAnothersChange(false);
    }, 60_000);

    it("are held to it where this server can't read whether roles changed, too", async () => {
      await afterAnothersChange(true);
    }, 60_000);

    it("change nothing at Read only, whatever permission a workflow's submit asks for", async () => {
      /** A collection whose submit step asks for `permission`. */
      const asking = (permission: string) =>
        defineCollection({
          slug: `asks-${permission}`,
          status: true,
          versions: { drafts: true },
          workflow: defineWorkflow({
            slug: `flow-${permission}`,
            label: permission,
            stages: [
              { name: "writing", label: "Writing" },
              { name: "legal", label: "Legal" },
              { name: "cleared", label: "Cleared", allowsPublish: true },
            ],
            steps: [
              {
                name: "send",
                label: "Send",
                kind: "submit",
                from: "writing",
                to: "legal",
                permission,
              },
              {
                name: "clear",
                label: "Clear",
                kind: "approve",
                from: "legal",
                to: "cleared",
              },
            ],
          }),
          fields: [text({ name: "title" })],
        });
      const permissions = ["read", "update", "hand-in"];
      const collections = permissions.map(name => `asks-${name}`);
      const install = await boot(permissions.map(asking));
      const reader = await app(install, { level: "read", collections });
      const writer = await app(install, { level: "draft", collections });

      const submitted = async (collection: string, credential: Credential) => {
        const document = await draft(install.handle, collection);
        const body = await callTool(
          install.handlers,
          credential,
          "submit_for_review",
          {
            document,
            parts: [null],
            seen: await trustedSeen(install.handle, document, [null]),
            comment: "Ready",
          }
        );
        const stage = (await trustedPart(install.handle, document, null))
          ?.stage;
        if (body.result?.isError !== true) return { stage };
        const { code, data } = refusalOf(body);
        return { code, data, stage };
      };
      // Refused by the level and not by the step, which names its permission:
      // the step was never asked.
      const byLevel = { code: "FORBIDDEN", data: undefined, stage: "writing" };
      for (const collection of collections) {
        expect(await submitted(collection, reader), collection).toEqual(
          byLevel
        );
      }
      await siteOpens(install, "drafts", "read-only");
      for (const collection of collections) {
        expect(await submitted(collection, writer), collection).toEqual(
          byLevel
        );
      }
      // The control: allowed drafts by both, it submits, but not by a step
      // whose permission is the workflow's own.
      await siteOpens(install, "read-only", "drafts");
      for (const collection of ["asks-read", "asks-update"]) {
        expect(await submitted(collection, writer), collection).toEqual({
          stage: "legal",
        });
      }
      expect(await submitted("asks-hand-in", writer)).toMatchObject({
        code: "FORBIDDEN",
        data: { reason: "no-permission", permission: "hand-in-asks-hand-in" },
        stage: "writing",
      });
    });

    it("are told of a language the person may not read as of a document that isn't there", async () => {
      const install = await boot();
      const { handle, handlers, letter } = install;
      await saveIn(handle, letter, "es");
      const person = await anotherPerson(install, "editor", BOTH);
      const credential = await app(
        install,
        { level: "draft", collections: ["letters", "posts"] },
        person.credential
      );
      const review = dataOf(
        await callTool<{ parts: PartState[] }>(
          handlers,
          credential,
          "get_review_state",
          { document: letter }
        )
      );
      const parts = review.parts.map(({ part }) => part);
      expect(parts).toContain("en");
      expect(parts).not.toContain("es");
      const submit = {
        document: letter,
        parts: ["es"],
        seen: await trustedSeen(handle, letter, ["es"]),
        comment: "Ready for legal",
      };
      const ask = async (args: Record<string, unknown>) =>
        wordsOf(
          await callTool(handlers, credential, "submit_for_review", args)
        );
      const unreadable = await ask(submit);
      expect(unreadable.code).toBe("NOT_FOUND");
      for (const collection of ["letters", "posts", "nope"]) {
        const id = "00000000-0000-7000-8000-000000000000";
        expect(await ask({ ...submit, document: { collection, id } })).toEqual(
          unreadable
        );
      }
    });

    it("stop where core itself ended the pass between two calls of a request", async () => {
      const install = await boot();
      const credential = await app(install, DRAFT_POSTS);
      let asked = 0;
      install.recorder.stands = async (ctx, id) => {
        asked += 1;
        // Asked last of the first call's questions: the pass ends after them.
        if (asked === 2) await install.passes.end({ connectionId: id });
        return connectionRecorder.stands(ctx, id);
      };
      const answers = await answersOf(
        await sendAll(install, credential, [
          callOf(1, "get_initial_context"),
          callOf(2, "get_initial_context"),
          callOf(3, "get_initial_context"),
        ])
      );
      expect(
        [1, 2, 3].map(id => answers.get(id)?.result?.isError === true)
      ).toEqual([false, true, true]);
      // Core refuses first, so the record isn't asked again.
      expect(asked).toBe(2);
    });

    it("count one by one against the connection's own limit, however many a request holds", async () => {
      const install = await boot();
      const credential = await app(install, DRAFT_POSTS);
      const { limits } = install.ctx;
      if (limits === undefined) throw new Error("the plugin has no limits");
      const reserve = vi.spyOn(limits, "reserve");
      const calls = 7;
      await answersOf(
        await sendAll(install, credential, [
          ...Array.from({ length: calls }, (_, i) =>
            callOf(i + 1, "get_initial_context")
          ),
          callOf(calls + 1, "submit_for_review", {}),
        ])
      );
      const [connection] = [...install.recorder.connections.keys()];
      const key = `connection:${String(connection)}`;
      expect(reserve.mock.calls.map(([entries]) => entries)).toEqual([
        [{ rule: "endpoint-requests", key }],
        [
          { rule: "endpoint-reads", key, amount: calls },
          { rule: "endpoint-changes", key, amount: 1 },
        ],
        // The change had no input, so it was refused, and is recorded as that.
        [{ rule: "endpoint-refused-calls", key, amount: 1 }],
      ]);
    });

    it("are refused by every tool the endpoint serves once the connection ended, and reach nothing outside it before", async () => {
      const install = await boot();
      const { handle, handlers } = install;
      const person = await anotherPerson(install, "editor", BOTH);
      for (const document of [install.post, install.letter]) {
        await trustedAssign(handle, document, "en", person.id);
      }
      const credential = await app(install, DRAFT_POSTS, person.credential);

      /** For each tool, calls that ask for all it could tell of the letters. */
      const about: Record<string, readonly Record<string, unknown>[]> = {
        get_initial_context: [{}],
        get_workflow: [{ collection: "letters" }],
        get_review_state: [{ document: install.letter }],
        list_waiting_for_review: [{}, { limit: 100 }],
        submit_for_review: [await submitOf(install, install.letter)],
      };
      const served = await listTools(handlers, credential);
      expect(served.length).toBeGreaterThan(0);
      for (const { name } of served) {
        expect(
          about[name],
          `${name} is served to AI apps: say here how it could reach outside a connection`
        ).toBeDefined();
        for (const args of about[name] ?? []) {
          const said = JSON.stringify(
            await callTool(handlers, credential, name, args)
          );
          expect(said, name).not.toContain(SEALED);
          expect(said, name).not.toContain(install.letter.id);
          expect(said, name).not.toContain('"letters"');
        }
      }
      expect(await stageOf(install, install.letter)).toBe("writing");

      // The door lets each request in, and the connection ends before its call.
      for (const { name } of served) {
        const own = await app(install, DRAFT_POSTS, person.credential);
        const [args] = about[name] ?? [];
        endBefore(install, 2);
        const body = (
          await answersOf(await sendAll(install, own, [callOf(1, name, args)]))
        ).get(1);
        expect(body && refusalOf(body).code, name).toBe("AUTH_REQUIRED");
        install.recorder.stands = (ctx, id) =>
          connectionRecorder.stands(ctx, id);
      }
    });

    it("reach one tool that changes anything, and it submits for review", async () => {
      const install = await boot();
      const writes = (
        await listTools(install.handlers, await app(install, DRAFT_POSTS))
      )
        .filter(tool => tool.annotations?.readOnlyHint !== true)
        .map(tool => tool.name);
      // The list is whole, so a tool that saves an entry or a Single joins it by
      // a decision, and with a test of its own that it saves drafts and leaves a
      // published document as it is: an app's `update` permission alone doesn't
      // say so.
      expect(writes).toEqual(["submit_for_review"]);
    });
  }
);

describe("the endpoint's door", () => {
  afterEach(endInstall);

  /** The claims of a token, as anyone who holds it can read them. */
  const claimsOf = (token: string) =>
    JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")
    ) as { sub: string; cid: string; aud: string };

  const knock = (
    install: SignInInstall,
    credential: Credential,
    search = ""
  ): Promise<Response> =>
    install.handlers.POST(
      new Request(`${ISSUER}/admin/api/mcp${search}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          host: HOST,
          "mcp-protocol-version": "2025-11-25",
          ...credential,
        },
        body: JSON.stringify(callOf(1, "get_initial_context")),
      }),
      params("mcp")
    );

  it("answers no credential and a bad one with where to sign in, and never what was wrong", async () => {
    const install = await bootSignIn("sqlite");
    const { accessToken } = await connected(install, READ_POSTS);
    const { sub, cid } = claimsOf(accessToken);
    const sign = (claims: object, seconds: number, purpose: "aiAppPass") =>
      signAccessToken(
        claims as Record<string, unknown>,
        process.env.NEXTLY_SECRET ?? "",
        seconds,
        purpose
      );
    const aud = claimsOf(accessToken).aud;
    const ended = await connected(install, READ_POSTS);
    await install.passes.revoke(ended.refreshToken);

    // The control: signed here for this door, the same claims are let in.
    const good = await sign({ sub, cid, aud }, 900, "aiAppPass");
    expect((await knock(install, bearer(good))).status).toBe(200);

    const none = await knock(install, {});
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBe(CHALLENGE);
    // In the address it is no credential, however good.
    const inAddress = await knock(install, {}, `?access_token=${accessToken}`);
    expect(inAddress.status).toBe(401);
    expect(inAddress.headers.get("www-authenticate")).toBe(CHALLENGE);

    const bad = {
      junk: "no.such.token",
      "no key": "nx_live_nothing",
      expired: await sign({ sub, cid, aud }, -60, "aiAppPass"),
      "for another address": await sign(
        { sub, cid, aud: "https://other.example.com/admin/api/mcp" },
        900,
        "aiAppPass"
      ),
      "naming no address": await sign({ sub, cid }, 900, "aiAppPass"),
      ended: ended.accessToken,
    };
    const said = new Set<string>();
    for (const [what, token] of Object.entries(bad)) {
      const answer = await knock(install, bearer(token));
      expect(answer.status, what).toBe(401);
      expect(answer.headers.get("www-authenticate"), what).toBe(
        `${CHALLENGE}, error="invalid_token"`
      );
      const { error } = (await answer.json()) as {
        error: Record<string, unknown>;
      };
      const { requestId: _own, ...words } = error;
      said.add(JSON.stringify(words));
    }
    expect([...said]).toEqual([
      JSON.stringify({
        code: "AUTH_REQUIRED",
        message: "Authentication required.",
      }),
    ]);
  });

  it("says to try again later while the site or the person's role lets no app in, and takes the same token after", async () => {
    const install = await bootSignIn("sqlite");
    const person = await anotherPerson(install);
    const { accessToken } = await connected(
      install,
      READ_POSTS,
      person.credential
    );
    const status = async () =>
      (await knock(install, bearer(accessToken))).status;
    expect(await status()).toBe(200);

    await siteOpens(install, "drafts", "off");
    const off = await knock(install, bearer(accessToken));
    expect(off.status).toBe(503);
    expect(off.headers.get("www-authenticate")).toBeNull();
    expect(await off.json()).toMatchObject({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Service unavailable. Please try again later.",
      },
    });
    await siteOpens(install, "off", "drafts");
    expect(await status()).toBe(200);

    let roles: readonly string[] = [];
    await siteLetsConnect(install, roleIds => {
      roles = roleIds;
      return { who: "super-admins" };
    });
    expect(await status()).toBe(503);
    await siteLetsConnect(install, () => ({ who: "chosen", roleIds: roles }));
    expect(await status()).toBe(200);
  });

  it("serves an API key as it does on a site with no sign-in, whatever the AI access", async () => {
    const install = await bootSignIn("sqlite");
    const { key } = await keyGranting(install.handle, "door", ["read-pages"]);
    for (const [from, to] of [
      ["drafts", "off"],
      ["off", "read-only"],
    ] as const) {
      await siteOpens(install, from, to);
      const body = await callTool<{ entities: unknown }>(
        install.handlers,
        bearer(key),
        "get_initial_context",
        {}
      );
      expect(dataOf(body).entities).toEqual([
        { slug: "pages", kind: "collection" },
      ]);
    }
  });
});
