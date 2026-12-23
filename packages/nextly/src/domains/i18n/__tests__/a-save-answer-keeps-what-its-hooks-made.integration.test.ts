/**
 * A save that leaves a repeater or a group out answers with the texts stored inside it, and a
 * hook that reshapes the answer still has the last word: what a field-level `afterChange` puts
 * into such a container stays in the answer (a text it changed, one it cleared, a row it took
 * out), and only the texts no hook changed are filled from storage. A Single's own `afterChange`
 * runs after the commit, for side effects, and reshapes no answer: there the stored text is
 * answered.
 *
 * The plausible broken answer lays the stored texts over the container whatever a hook made of
 * it, so the hook's value is replaced by the stored one; the separating cases give the stored
 * text and the hook's text different, non-blank values, beside a container whose hook changes
 * nothing.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
  text,
  type FieldConfig,
} from "../../../config";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";

type Doc = Record<string, unknown>;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A translated text and a shared value beside it. */
const texts = (): FieldConfig[] => [
  text({ name: "note", localized: true }),
  number({ name: "size", localized: false }),
];

const CASES = getConfiguredTestDialects().flatMap(dialect =>
  STORAGE_MODES.flatMap(storage =>
    (["entry", "Single"] as const).map(kind => ({ dialect, storage, kind }))
  )
);

describe.each(CASES)(
  "a $kind's answer to a save of its title alone, with hooks on its containers ($dialect, $storage.name)",
  ({ dialect, storage, kind }) => {
    async function boot() {
      const heard = { box: 0, lines: 0, trimmed: 0, parts: 0 };
      const fields: FieldConfig[] = [
        text({ name: "title" }),
        // Its hook changes the text it answers with.
        group({
          name: "box",
          fields: texts(),
          hooks: {
            afterChange: [
              ({ value }) => {
                heard.box += 1;
                return value && typeof value === "object"
                  ? { ...(value as Doc), note: "presentation" }
                  : value;
              },
            ],
          },
        }),
        repeater({
          name: "lines",
          fields: texts(),
          hooks: {
            afterChange: [
              ({ value }) => {
                heard.lines += 1;
                return Array.isArray(value)
                  ? value.map(row => ({ ...(row as Doc), note: "shown" }))
                  : value;
              },
            ],
          },
        }),
        // Each row holds a field group of one of two kinds, each with an
        // `inside` group of its own texts; the hook changes a text only the
        // second kind has.
        repeater({
          name: "parts",
          fields: [
            fieldGroup({ name: "piece", components: ["alpha", "beta"] }),
          ],
          hooks: {
            afterChange: [
              ({ value }) => {
                heard.parts += 1;
                return Array.isArray(value)
                  ? value.map(row => {
                      const piece = (row as Doc).piece as Doc | undefined;
                      const inside = (piece?.inside ?? {}) as Doc;
                      // The second kind, by the type its instance records: the
                      // answer's rows hold no text before the fill to tell it by.
                      return piece && Object.values(piece).includes("beta")
                        ? {
                            ...(row as Doc),
                            piece: {
                              ...piece,
                              inside: { ...inside, told: "hooked" },
                            },
                          }
                        : row;
                    })
                  : value;
              },
            ],
          },
        }),
        // Its hook takes the first row out of the answer: it stays out.
        repeater({
          name: "trimmed",
          fields: texts(),
          hooks: {
            afterChange: [
              ({ value }) => {
                heard.trimmed += 1;
                return Array.isArray(value) ? value.slice(1) : value;
              },
            ],
          },
        }),
        // Its hook clears the text: the blank it wrote is its answer.
        group({
          name: "cleared",
          fields: texts(),
          hooks: {
            afterChange: [
              ({ value }) =>
                value && typeof value === "object"
                  ? { ...(value as Doc), note: "" }
                  : value,
            ],
          },
        }),
        // Its hook changes nothing.
        group({
          name: "quiet",
          fields: texts(),
          hooks: { afterChange: [({ value }) => value] },
        }),
        // A Single's own hook returns another text for this one, which no answer takes.
        group({ name: "plain", fields: texts() }),
      ];
      const shared = { localized: true, fields } as const;
      current = await createTestNextly({
        dialect,
        perLanguageStorage: storage.perLanguageStorage,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "alpha",
            localized: true,
            fields: [
              group({
                name: "inside",
                fields: [text({ name: "said", localized: true })],
              }),
            ],
          }),
          defineFieldGroup({
            slug: "beta",
            localized: true,
            fields: [
              group({
                name: "inside",
                fields: [text({ name: "told", localized: true })],
              }),
            ],
          }),
        ],
        collections: [defineCollection({ slug: "pages", ...shared } as never)],
        singles: [
          defineSingle({
            slug: "home",
            ...shared,
            hooks: {
              afterChange: [
                (context: { data?: unknown }) => {
                  const data = context.data as Doc;
                  const plain = data.plain as Doc | undefined;
                  return plain
                    ? { ...data, plain: { ...plain, note: "display" } }
                    : data;
                },
              ],
            },
          } as never),
        ],
      });
      const t = current;
      await superAdminUser(t, "boss");
      const { key } = await t.getService("apiKeyService").createApiKey("boss", {
        name: "boss",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const handlers = createDynamicHandlers();
      const call = async (
        method: "GET" | "POST" | "PATCH",
        path: string,
        body?: Doc
      ) => {
        const response = await handlers[method](
          new Request(`http://localhost/api/${path}`, {
            method,
            headers: {
              origin: "http://localhost",
              "content-type": "application/json",
              authorization: `Bearer ${key}`,
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          }),
          {
            params: Promise.resolve({ params: path.split("?")[0]!.split("/") }),
          }
        );
        const json = (await response.json()) as Doc;
        expect(response.status, JSON.stringify(json)).toBeLessThan(300);
        return (json.item ?? json.data ?? json) as Doc;
      };
      const stored = (where: string): Doc => ({
        note: `${where} stored`,
        size: 3,
      });
      const content: Doc = {
        title: "One",
        box: stored("box"),
        lines: [stored("first line"), stored("second line")],
        quiet: stored("quiet"),
        trimmed: [stored("first kept"), stored("second kept")],
        parts: [
          {
            piece: {
              _componentType: "alpha",
              inside: { said: "alpha stored" },
            },
          },
          {
            piece: { _componentType: "beta", inside: { told: "beta stored" } },
          },
        ],
        cleared: stored("cleared"),
        plain: stored("plain"),
      };
      let at = "singles/home";
      if (kind === "entry") {
        const made = await call("POST", "collections/pages/entries?locale=en", {
          ...content,
          slug: "one",
        });
        at = `collections/pages/entries/${String(made.id)}`;
      } else {
        await call("PATCH", `${at}?locale=en`, {
          ...content,
          _overwrite: true,
        });
      }
      heard.box = 0;
      heard.lines = 0;
      heard.trimmed = 0;
      heard.parts = 0;
      const answer = await call("PATCH", `${at}?locale=en`, {
        title: "Other",
        _overwrite: true,
      });
      const read = await call(
        "GET",
        `${at}?locale=en&fallback-locale=none&depth=0`
      );
      return { answer, read, heard };
    }

    it("keeps the text a container's hook put into the answer", async () => {
      const { answer, heard } = await boot();
      // The hooks ran on this save, so their values are the ones to keep.
      expect(heard.box).toBeGreaterThan(0);
      expect(heard.lines).toBeGreaterThan(0);
      expect((answer.box as Doc).note).toBe("presentation");
      expect((answer.lines as Doc[]).map(row => row.note)).toEqual([
        "shown",
        "shown",
      ]);
    });

    it("keeps a text a container's hook changed in a row of its second kind", async () => {
      const { answer, read, heard } = await boot();
      expect(heard.parts).toBeGreaterThan(0);
      const pieces = (answer.parts as Doc[]).map(row => row.piece as Doc);
      expect((pieces[0]?.inside as Doc).said).toBe("alpha stored");
      expect((pieces[1]?.inside as Doc).told).toBe("hooked");
      const stored = (read.parts as Doc[]).map(row => row.piece as Doc);
      expect((stored[1]?.inside as Doc).told).toBe("beta stored");
    });

    it("keeps a row a container's hook took out of the answer out", async () => {
      const { answer, read, heard } = await boot();
      expect(heard.trimmed).toBeGreaterThan(0);
      // The row the hook kept, with its stored text; the one it took out stays out.
      expect((answer.trimmed as Doc[]).map(row => row.note)).toEqual([
        "second kept stored",
      ]);
      // Only the answer: both rows stay stored.
      expect((read.trimmed as Doc[]).map(row => row.note)).toEqual([
        "first kept stored",
        "second kept stored",
      ]);
    });

    it("keeps a text a container's hook cleared blank", async () => {
      const { answer, read } = await boot();
      expect((answer.cleared as Doc).note).toBe("");
      expect((answer.cleared as Doc).size).toBe(3);
      // Only the answer: the stored text stays.
      expect((read.cleared as Doc).note).toBe("cleared stored");
    });

    it("fills the texts no hook changed from storage", async () => {
      const { answer, read } = await boot();
      expect((answer.quiet as Doc).note).toBe("quiet stored");
      expect((read.box as Doc).note).toBe("box stored");
      for (const name of ["box", "quiet", "plain"]) {
        expect((answer[name] as Doc).size, name).toBe(3);
      }
    });

    it("fills a container no field hook touches from storage, whatever a Single's own after-hook returns", async () => {
      const { answer } = await boot();
      expect((answer.plain as Doc).note).toBe("plain stored");
    });
  }
);
