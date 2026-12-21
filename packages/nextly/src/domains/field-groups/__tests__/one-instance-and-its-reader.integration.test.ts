/**
 * A waiting change an earlier release stored without some of a field group's values is read with
 * them as they are live. Whoever may not read such a value must not meet it there either: not in a
 * read or an answer, not in the history, not in a comparison, not in an event.
 *
 * Broken by laying the live value on after the read rules ran, or by a version, a comparison or an
 * event that names a field this person was never told of before.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

// The layout every installation runs, the one earlier releases held such changes in.
perLanguageStorageSuite();

const VERSIONS = "nextly_versions";
const published = { status: "published" };
/** Values told apart from everything else in an answer: a shared one, and a language's text. */
const HIDDEN = { secret: 48_151_623, veil: "behind the veil" };
const hidden = {
  read: ({ user }: { user?: { id?: string } | null }) => user?.id !== "refused",
};
const parsed = (value: unknown): unknown =>
  typeof value === "string" ? JSON.parse(value) : value;

const lead = fieldGroup({ name: "lead", components: ["quote", "note"] });
/**
 * Where the instance sits, and which of the missing values a change is read with there. In a row
 * only a language's text is, so a row's missing shared value stays missing.
 */
const PLACES = [
  {
    where: "on the document",
    field: lead,
    holding: (instance: Doc): Doc => ({ lead: instance }),
    filled: ["secret", "veil"] as const,
  },
  {
    where: "in a row",
    field: repeater({ name: "stack", fields: [lead] }),
    holding: (instance: Doc): Doc => ({ stack: [{ lead: instance }] }),
    filled: ["veil"] as const,
  },
];

/** `value` without the hidden fields, at any depth, and how many it held. */
function withoutHidden(value: unknown): { left: unknown; dropped: number } {
  let dropped = 0;
  const left: unknown = JSON.parse(JSON.stringify(value), (key, held) => {
    if (!(key in HIDDEN)) return held as unknown;
    dropped += 1;
    return undefined;
  });
  return { left, dropped };
}

describeEachDialect("a value taken from live and its reader", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  /** Live, then changed by somebody who may, the change stored without the hidden values. */
  async function heldWithout(
    kind: string,
    { field, holding }: (typeof PLACES)[number]
  ) {
    const options = {
      localized: true,
      status: true,
      versions: { drafts: true },
      fields: [
        text({ name: "title" }),
        number({ name: "size", localized: false }),
        field,
      ],
    };
    t = await createTestNextly({
      dialect,
      fieldGroups: [
        defineFieldGroup({
          slug: "quote",
          fields: [
            text({ name: "words" }),
            number({ name: "secret", localized: false, access: hidden }),
            text({ name: "veil", access: hidden }),
          ],
        }),
        defineFieldGroup({ slug: "note", fields: [text({ name: "words" })] }),
      ],
      collections: [defineCollection({ slug: "pages", ...options })],
      singles: [defineSingle({ slug: "home", ...options })],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    for (const person of ["allowed", "refused"]) {
      await superAdminUser(t, person);
    }
    const by = {
      allowed: await documentRequests(t, "allowed"),
      refused: await documentRequests(t, "refused"),
    };
    const { send, ok, read, save } = by.allowed;
    const content = {
      title: "first",
      ...holding({ _componentType: "quote", words: "first", ...HIDDEN }),
      ...published,
    };
    let path = "singles/home";
    if (kind === "entry") {
      const { id } = await ok(
        send("POST", "collections/pages/entries", content)
      );
      path = `collections/pages/entries/${String(id)}`;
    } else {
      await ok(save(path, "en", content));
    }

    // The whole document as the form shows it: the field's structure waits in the shared part and
    // its text in the language's.
    const { title: _title, status: _status, ...shown } = await read(path, "en");
    const changed = JSON.parse(
      JSON.stringify(shown).replaceAll('"first"', '"waiting words"')
    ) as Doc;
    const { lead: instance, stack } = changed;
    await ok(
      save(path, "en", {
        title: "second",
        size: 2,
        ...(stack ? { stack } : { lead: instance }),
      })
    );
    let dropped = 0;
    const versions = await t.adapter.select<{
      id: string;
      versionNo: number | null;
      snapshot: unknown;
    }>(VERSIONS, {});
    for (const { id, versionNo, snapshot } of versions) {
      if (versionNo !== null) continue;
      const without = withoutHidden(parsed(snapshot));
      dropped += without.dropped;
      await t.adapter.update(
        VERSIONS,
        { snapshot: JSON.stringify(without.left) },
        { and: [{ column: "id", op: "=", value: id }] }
      );
    }
    // What makes this the earlier release's change: both values were there to leave out.
    expect(dropped).toBeGreaterThanOrEqual(2);
    // The next save records a version of the change as it is read now.
    await ok(save(path, "en", { title: "third" }));
    return { by, path };
  }

  /** Everything `person` can ask about the document, by what it is. */
  async function answers(
    kind: string,
    path: string,
    person: string,
    { send }: Awaited<ReturnType<typeof documentRequests>>
  ) {
    const asked = async (more: string) => {
      const { status, json } = await send("GET", `${path}${more}`);
      expect(status, JSON.stringify(json)).toBe(200);
      return json;
    };
    const inCode = {
      draft: true,
      status: "all" as const,
      locale: "en",
      user: { id: person },
      overrideAccess: false,
    };
    const list = await asked("/versions?limit=50");
    const numbers = ((list.items ?? list.data) as Doc[])
      .filter(({ versionNo }) => versionNo != null)
      .map(({ versionNo }) => Number(versionNo))
      .sort((a, b) => a - b);
    const versions = await Promise.all(
      numbers.map(versionNo => asked(`/versions/${versionNo}`))
    );
    const [first, last] = [numbers[0], numbers[numbers.length - 1]];
    return {
      versions: versions.map(json => (json.item ?? json) as Doc),
      comparison: await asked(`/versions/diff?from=${first}&to=${last}`),
      others: {
        "the form's read": await asked(
          "?locale=en&fallback-locale=none&draft=1"
        ),
        "the API's read":
          kind === "entry"
            ? await t!.nextly.findByID({
                collection: "pages",
                id: path.split("/").at(-1)!,
                ...inCode,
              })
            : await t!.nextly.findSingle({ slug: "home", ...inCode }),
        "the list of versions": list,
        "the history's events": await asked("/events"),
      },
    };
  }

  describe.each(PLACES)("of an instance $where", place => {
    it.each(["entry", "Single"])(
      "gives nothing of it away, of a %s, to somebody who may not read it",
      async kind => {
        const { by, path } = await heldWithout(kind, place);
        const values = Object.values(HIDDEN).map(String);

        // The control: whoever may read them is given each value the change is read with.
        const allowed = await answers(kind, path, "allowed", by.allowed);
        for (const where of ["the form's read", "the API's read"] as const) {
          const told = JSON.stringify(allowed.others[where]);
          for (const name of place.filled) {
            expect(told, where).toContain(String(HIDDEN[name]));
          }
        }
        const newest = JSON.stringify(allowed.versions.at(-1));
        for (const name of place.filled) {
          expect(newest).toContain(String(HIDDEN[name]));
        }

        const refused = await answers(kind, path, "refused", by.refused);
        for (const [where, answer] of Object.entries(refused.others)) {
          const told = JSON.stringify(answer);
          for (const part of [...values, ...Object.keys(HIDDEN)]) {
            expect(told, where).not.toContain(part);
          }
        }
        expect(JSON.stringify(refused.others["the form's read"])).toContain(
          "waiting words"
        );

        // A version and a comparison say which fields they withhold. The change's newest version
        // names none that the published one didn't.
        const [before, after] = [refused.versions[0], refused.versions.at(-1)!];
        const named = before.withheld as string[];
        expect(named.filter(name => /secret|veil/.test(name))).toHaveLength(2);
        expect(named).toEqual(
          expect.arrayContaining(after.withheld as string[])
        );
        for (const { withheld: _withheld, ...version } of refused.versions) {
          const told = JSON.stringify(version);
          for (const part of [...values, ...Object.keys(HIDDEN)]) {
            expect(told, "a version").not.toContain(part);
          }
        }
        const compared = JSON.stringify(refused.comparison);
        expect(compared).toContain("waiting words");
        for (const value of values) expect(compared).not.toContain(value);

        // Their own save answers with the change as they may read it.
        const { status, json } = await by.refused.save(path, "en", {
          title: "fourth",
        });
        const told = JSON.stringify(json);
        expect(status, told).toBe(200);
        for (const part of [...values, ...Object.keys(HIDDEN)]) {
          expect(told, "the answer to a save").not.toContain(part);
        }
      }
    );

    it.each(["entry", "Single"])(
      "is in no event of a %s as a value that changed",
      async kind => {
        const { by, path } = await heldWithout(kind, place);
        const events = async () =>
          (
            await t!.adapter.select<{
              id: string;
              type: string;
              payload: unknown;
            }>("nextly_events", {})
          ).map(
            ({ id, type, payload }) =>
              ({ ...(parsed(payload) as Doc), rowId: id, type }) as Doc & {
                type: string;
                rowId: string;
              }
          );
        // What a held save itself records is followed up on its own; here only the publish counts.
        // Told apart by id: a database needn't hand the rows back in the order they were written.
        const before = new Set((await events()).map(({ rowId }) => rowId));
        await by.allowed.ok(by.allowed.save(path, "en", published));
        const sent = (await events()).filter(({ rowId }) => !before.has(rowId));
        // The control: the change went live and its publish was recorded.
        expect(JSON.stringify(sent)).toContain("waiting words");
        // The value is live already where it was taken from: the publish neither empties it nor
        // brings it in as a change.
        const instanceIn = (document: unknown): Doc | undefined => {
          const { lead, stack } = (document ?? {}) as Doc;
          const held =
            stack === undefined ? lead : one((stack as Doc[])[0]?.lead);
          return one(held);
        };
        for (const event of sent) {
          for (const name of place.filled) {
            expect(instanceIn(event.data)?.[name], event.type).toBe(
              HIDDEN[name]
            );
            expect(instanceIn(event.previous)?.[name], event.type).toBe(
              HIDDEN[name]
            );
          }
        }
      }
    );
  });
});
