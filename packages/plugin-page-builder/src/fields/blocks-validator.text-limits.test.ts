/**
 * A page's save holds each short text to the limit its block declares on
 * the prop, counted as people see characters: a Form's Button text 200, a
 * field's Label and each Option 500, the After sending message 1,000, a
 * Button's Label 200, an Icon's Screen reader label 200.
 *
 * The save is the one place every writer reaches (the editor, the API, an
 * import, a duplicate), so each is judged here alike: a create judged on its
 * own, and an update against the forms it changes, where a text the page
 * already stored over its limit is kept until that text is changed.
 *
 * @module blocks-validator.text-limits.test
 */
import {
  createBlockRegistry,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { button, form, icon } from "@nextlyhq/blocks-react/blocks";
import type { PluginFieldWrite } from "@nextlyhq/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { validateBlocksValue } from "./blocks-validator";
import { blocksFieldType } from "./blocksField";

/** The site's block registry these tests seed and judge against. */
const blocks = createBlockRegistry();

beforeEach(() => {
  blocks.register([form, button, icon] as never, { source: "core" });
});

afterEach(() => {
  blocks.clear();
});

const FORM_ID = "11111111-1111-4111-8111-111111111111";
const COPY_ID = "22222222-2222-4222-8222-222222222222";
const BUTTON_ID = "33333333-3333-4333-8333-333333333333";
const ICON_ID = "44444444-4444-4444-8444-444444444444";

/** `count` letters. */
const letters = (count: number): string => "a".repeat(count);

/** A page holding a Form with `props` over its defaults, at `id`. */
function formNode(props: Record<string, unknown>, id = FORM_ID) {
  return {
    id,
    type: "core/form",
    version: form.version,
    props: { ...(form.defaultProps as object), ...props },
  };
}

function page(...nodes: unknown[]): BlockDocument {
  return { formatVersion: 1, kind: "page", nodes } as BlockDocument;
}

/** The save's issues for `value` judged on its own, as a create is. */
function judged(value: unknown, stored?: readonly BlockDocument[]) {
  return validateBlocksValue(
    value,
    "content",
    "Content",
    {},
    blocks,
    undefined,
    stored
  );
}

describe("the save's limits on a block's short texts", () => {
  it("refuses a 201-character Button text, naming the block and the field", () => {
    expect(judged(page(formNode({ submitText: letters(201) })))).toEqual([
      {
        path: "content",
        code: "TEXT_TOO_LONG",
        message:
          "Content: the Form block's Button text must be 200 characters or less.",
      },
    ]);
  });

  it("accepts 200, counted as people see characters", () => {
    expect(judged(page(formNode({ submitText: letters(200) })))).toEqual([]);
    // Two hundred emoji families, 2,200 UTF-16 units: 200 characters.
    expect(judged(page(formNode({ submitText: "👨‍👩‍👧".repeat(200) })))).toEqual(
      []
    );
    // Two hundred Urdu letters each with a kasra and a shadda.
    expect(judged(page(formNode({ submitText: "بِّ".repeat(200) })))).toEqual(
      []
    );
    expect(
      judged(page(formNode({ submitText: "بِّ".repeat(201) }))).map(
        issue => issue.code
      )
    ).toEqual(["TEXT_TOO_LONG"]);
  });

  it("refuses a field's Label and an Option past 500, and the message past 1,000", () => {
    const issues = judged(
      page(
        formNode({
          fields: [
            { label: letters(501), type: "text" },
            { label: "Size", type: "select", options: ["S", letters(501)] },
          ],
          message: letters(1001),
        })
      )
    );
    expect(issues.map(issue => issue.message)).toEqual([
      "Content: the Form block's Fields 1, Label must be 500 characters or less.",
      "Content: the Form block's Fields 2, Options 2 must be 500 characters or less.",
      "Content: the Form block's Message must be 1,000 characters or less.",
    ]);
    expect(
      judged(
        page(
          formNode({
            fields: [
              { label: letters(500), type: "select", options: [letters(500)] },
            ],
            message: letters(1000),
          })
        )
      )
    ).toEqual([]);
  });

  it("refuses a Button's Label and an Icon's Screen reader label past 200", () => {
    const issues = judged(
      page(
        {
          id: BUTTON_ID,
          type: "core/button",
          version: button.version,
          props: { label: letters(201) },
        },
        {
          id: ICON_ID,
          type: "core/icon",
          version: icon.version,
          props: { icon: "lucide:star", label: letters(201) },
        }
      )
    );
    expect(issues.map(issue => issue.message)).toEqual([
      "Content: the Button block's Label must be 200 characters or less.",
      "Content: the Icon block's Screen reader label must be 200 characters or less.",
    ]);
  });

  it("holds a text as deep in lists as the editor draws it, and no deeper", () => {
    // Lists of records nested four deep: the editor draws the texts of the
    // fourth list's records, and no list inside them.
    const level = (inner: Record<string, unknown>) => ({
      type: "array",
      of: "object",
      item: inner,
    });
    const note = { type: "text", label: "Note", maxLength: 10 };
    blocks.register(
      [
        {
          name: "acme/nested",
          version: 1,
          description: "Lists in lists.",
          example: { props: {} },
          editor: { label: "Nested" },
          props: {
            a: level({
              b: level({
                c: level({ d: level({ note, e: level({ note }) }) }),
              }),
            }),
          },
          render: () => null,
        },
      ] as never,
      { source: "acme" }
    );
    const deep = (value: Record<string, unknown>) => ({
      id: "55555555-5555-4555-8555-555555555555",
      type: "acme/nested",
      version: 1,
      props: { a: [{ b: [{ c: [{ d: [value] }] }] }] },
    });
    expect(
      judged(page(deep({ note: letters(11) }))).map(issue => issue.message)
    ).toEqual([
      "Content: the Nested block's a 1, b 1, c 1, d 1, Note must be 10 characters or less.",
    ]);
    // A list one level past what the editor draws is the document's alone.
    expect(judged(page(deep({ e: [{ note: letters(11) }] })))).toEqual([]);
  });

  it("limits no text the block declares no limit on", () => {
    // A field's sent name declares none: the document's own caps hold it.
    expect(
      judged(page(formNode({ fields: [{ label: "A", name: letters(5000) }] })))
    ).toEqual([]);
  });

  it("keeps a stored text over its limit until that text is changed", () => {
    const stored = page(formNode({ submitText: letters(250) }));
    // The text left as it was, beside an unrelated edit, is kept.
    expect(
      judged(page(formNode({ submitText: letters(250), message: "Thanks" })), [
        stored,
      ])
    ).toEqual([]);
    // Changed, and still over, it is refused.
    expect(
      judged(page(formNode({ submitText: letters(240) })), [stored]).map(
        issue => issue.code
      )
    ).toEqual(["TEXT_TOO_LONG"]);
  });

  it("keeps a stored over-long text only where it was, and only once", () => {
    const long = letters(600);
    const stored = page(formNode({ fields: [{ label: long, type: "text" }] }));
    // Its field moved down the list: the same text at the same place.
    expect(
      judged(
        page(
          formNode({
            fields: [
              { label: "Name", type: "text" },
              { label: long, type: "text" },
            ],
          })
        ),
        [stored, stored]
      )
    ).toEqual([]);
    // Pasted into a second field's label as well: the copy is new.
    expect(
      judged(
        page(
          formNode({
            fields: [
              { label: long, type: "text" },
              { label: long, type: "text" },
            ],
          })
        ),
        [stored, stored]
      ).map(issue => issue.message)
    ).toEqual([
      "Content: the Form block's Fields 2, Label must be 500 characters or less.",
    ]);
    // Moved into an option, another place with the same limit: new there.
    expect(
      judged(
        page(
          formNode({
            fields: [{ label: "Size", type: "select", options: [long] }],
          })
        ),
        [stored]
      ).map(issue => issue.code)
    ).toEqual(["TEXT_TOO_LONG"]);
  });

  it("refuses a duplicated block over a limit, while the original is kept", () => {
    const stored = page(formNode({ submitText: letters(250) }));
    const issues = judged(
      page(
        formNode({ submitText: letters(250) }),
        formNode({ submitText: letters(250) }, COPY_ID)
      ),
      [stored]
    );
    expect(issues.map(issue => issue.message)).toEqual([
      "Content: the Form block's Button text must be 200 characters or less.",
    ]);
  });
});

/** An entry write whose stored forms are `stored`. */
function update(stored: BlockDocument): PluginFieldWrite {
  return {
    kind: "collection",
    slug: "pages",
    id: "p1",
    inTransaction: false,
    // Trusted code, so the role's Page Builder switches are not what is judged here.
    caller: { kind: "system", can: () => Promise.resolve(true) },
    readStored: async () => ({ kind: "value", value: stored }),
  };
}

/** The blocks field's verdict on a write of `value`. */
async function save(value: unknown, write?: PluginFieldWrite) {
  const field = blocksFieldType(undefined, undefined, blocks);
  const verdict = await field.validate?.(value, {
    path: "content",
    field: { name: "content", type: "blocks", label: "Content" },
    ...(write === undefined ? { notAnEntryWrite: true } : { write }),
    data: {},
  } as never);
  return Array.isArray(verdict)
    ? verdict.map(issue => (issue as { code?: string }).code)
    : verdict;
}

describe("every way a page is written", () => {
  it("refuses a create over a limit: the API, an import, a duplicated page", async () => {
    expect(await save(page(formNode({ submitText: letters(201) })))).toEqual([
      "TEXT_TOO_LONG",
    ]);
  });

  it("refuses an update that makes a text too long", async () => {
    const stored = page(formNode({ submitText: "Send" }));
    expect(
      await save(page(formNode({ submitText: letters(201) })), update(stored))
    ).toEqual(["TEXT_TOO_LONG"]);
  });

  it("saves an update that leaves a stored over-long text as it was", async () => {
    const stored = page(formNode({ submitText: letters(250) }));
    expect(
      await save(
        page(formNode({ submitText: letters(250), message: "Thanks" })),
        update(stored)
      )
    ).toBe(true);
  });
});
