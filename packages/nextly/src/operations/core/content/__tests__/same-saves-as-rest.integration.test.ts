/**
 * The same saves through REST and through `content.create` and `content.update`, as an author who
 * may only create, an editor who may create and change, and a viewer who may do neither.
 *
 * - whoever REST lets save, the operation lets save, and nobody else;
 * - what is let through is stored alike: a new entry is a draft, a change of a published one waits
 *   beside it, and visitors read what they read before;
 * - what is refused stores nothing, on either road.
 *
 * What separates a correct operation from a plausible broken one: one that runs as trusted code
 * saves for the author and the viewer too, and one that asks a permission of its own refuses the
 * author's new entry, which REST takes.
 */
// Sessions sign with it, and it is read when the site starts.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { siteActorFor } from "../../../../api/command-door/site-actor";
import { buildClaims } from "../../../../auth/jwt/claims";
import { signAccessToken } from "../../../../auth/jwt/sign";
import {
  account,
  adapterOf,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import {
  giveRole,
  role,
} from "../../../../domains/workflows/__tests__/helpers/step-harness";
import { NextlyError } from "../../../../errors/nextly-error";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../../routeHandler";
import type { SavedOutput } from "../input";

import { contentSite, made, PAPERS, type ContentSite } from "./content-site";

// Drafts kept as every installation keeps them.
perLanguageStorageSuite();

/** The author, the editor and the viewer, by their accounts. */
const PEOPLE = { author: "au", editor: "ed", viewer: "vi" } as const;
type Person = keyof typeof PEOPLE;

/** How a save ended, on either road: with the entry it left, or refused for want of a permission. */
type Ended = { saved: string } | "not allowed";

/** Who may do what, whichever road they take. */
const MAY: Readonly<Record<Person, { create: boolean; update: boolean }>> = {
  author: { create: true, update: false },
  editor: { create: true, update: true },
  viewer: { create: false, update: false },
};

const ENTRIES = ["collections", PAPERS, "entries"];
const trusted = { overrideAccess: true } as const;

describe.each(getConfiguredTestDialects())(
  "a save through REST and through the operations (%s)",
  dialect => {
    let site: ContentSite;

    beforeAll(async () => {
      site = await contentSite(dialect);
      await account(site.t, PEOPLE.author, "Au", minute(4));
      await giveRole(
        site.t,
        PEOPLE.author,
        await role(site.t, "content-author", [
          ["read", PAPERS],
          ["create", PAPERS],
        ])
      );
    }, 180_000);
    afterAll(async () => {
      await site?.destroy();
    });

    /** One REST call as the person's session sends it. */
    async function throughRest(
      person: Person,
      method: "POST" | "PATCH",
      path: string[],
      body: object
    ): Promise<Ended> {
      const userId = PEOPLE[person];
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: `${userId}@example.test`,
          name: userId,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      const response = await createDynamicHandlers()[method](
        new Request(`http://localhost/api/${path.join("/")}`, {
          method,
          headers: {
            cookie: `nextly_session=${token}`,
            origin: "http://localhost",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      const answer = (await response.json()) as { item?: { id?: unknown } };
      if (response.status === 403) return "not allowed";
      if (!response.ok) {
        throw new Error(`${response.status}: ${JSON.stringify(answer)}`);
      }
      return { saved: String(answer.item?.id) };
    }

    /** One run through the site's door, as the person's own command-line sign-in. */
    async function throughOperation(
      person: Person,
      operation: "content.create" | "content.update",
      input: object
    ): Promise<Ended> {
      const actorFor = siteActorFor(adapterOf(site.t));
      const actor = await actorFor({
        kind: "cli",
        credential: {
          purpose: "cli-sign-in",
          userId: PEOPLE[person],
          credentialId: `${PEOPLE[person]}-sign-in`,
        },
      } as unknown as Parameters<typeof actorFor>[0]);
      const { status, error, result } = await site.run(
        { ...actor, door: "site" },
        operation,
        input
      );
      if (status === "done") {
        return { saved: String((result as SavedOutput).id) };
      }
      if (NextlyError.isCode(error, "ACTING_PERSON_NOT_PERMITTED")) {
        return "not allowed";
      }
      throw new Error(`${operation} ended ${status}`, { cause: error });
    }

    /** What is stored of an entry: its draft, and the title visitors read, if any. */
    async function stored(id: string) {
      const at = { collection: PAPERS, id, ...trusted } as const;
      const draft = await site.t.nextly.findByID({
        ...at,
        draft: true,
        status: "all",
      });
      const live = await site.t.nextly
        .findByID({ ...at, status: "published" })
        .catch((error: unknown) => {
          if (NextlyError.isNotFound(error)) return null;
          throw error;
        });
      const { title, summary, status } = (draft ?? {}) as Record<
        string,
        unknown
      >;
      return { title, summary, status, live: live?.title ?? null };
    }
    const count = async () =>
      (
        await site.t.nextly.find({
          collection: PAPERS,
          status: "all",
          ...trusted,
        })
      ).meta.total;

    it.each(Object.keys(MAY) as Person[])(
      "makes a new entry for the %s alike",
      async person => {
        const fields = { title: "New", summary: "Short" };
        const before = await count();
        const ends = [
          await throughRest(person, "POST", ENTRIES, fields),
          await throughOperation(person, "content.create", {
            collection: PAPERS,
            fields,
          }),
        ];
        if (!MAY[person].create) {
          expect(ends).toEqual(["not allowed", "not allowed"]);
          expect(await count()).toBe(before);
          return;
        }
        expect(await count()).toBe(Number(before) + 2);
        for (const end of ends) {
          if (end === "not allowed") throw new Error("refused");
          expect(await stored(end.saved)).toEqual({
            ...fields,
            status: "draft",
            live: null,
          });
        }
      }
    );

    it.each(
      (Object.keys(MAY) as Person[]).flatMap(person =>
        (["published", "draft"] as const).map(
          status => [person, status] as const
        )
      )
    )("changes for the %s an entry that is %s alike", async (person, status) => {
      const was = { title: "Old", summary: "Short" };
      const [forRest, forRun] = [
        await made(site, PAPERS, { ...was, status }),
        await made(site, PAPERS, { ...was, status }),
      ];
      const before = await stored(forRun);
      expect(before.live).toBe(status === "published" ? "Old" : null);
      const { _rev: rev } = (await site.t.nextly.findByID({
        collection: PAPERS,
        id: forRun,
        draft: true,
        status: "all",
        ...trusted,
      })) as { _rev?: string };

      const ends = [
        await throughRest(person, "PATCH", [...ENTRIES, forRest], {
          title: "New",
          _overwrite: true,
        }),
        await throughOperation(person, "content.update", {
          collection: PAPERS,
          id: forRun,
          rev,
          fields: { title: "New" },
        }),
      ];
      const may = MAY[person].update;
      expect(ends).toEqual(
        may
          ? [{ saved: forRest }, { saved: forRun }]
          : ["not allowed", "not allowed"]
      );
      const after = await stored(forRun);
      expect(after).toMatchObject({
        title: may ? "New" : "Old",
        // What visitors read is as it was.
        live: before.live,
      });
      expect(await stored(forRest)).toEqual(after);
    });
  }
);
