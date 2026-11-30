import type { NamedClass } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { withCoreLooks } from "./core-looks";
import { checkStoredClasses } from "./site-style-record";
import { classOverrideOf, resolveSiteStyle } from "./site-style";

/*
 * The block style marks a site stores: ★ (`starred`, the style a block of its
 * type has until another is picked) and `hidden` (a built-in style not
 * offered to blocks), and the rule that a built-in block style keeps its name.
 */

const policy = { defaults: withCoreLooks(undefined) };
const configured = policy.defaults.classes ?? [];

function builtIn(id: string): NamedClass {
  const found = configured.find(entry => entry.id === id);
  if (found === undefined) throw new Error(`no built-in ${id}`);
  return found;
}

const outline = builtIn("look:core/button:outline");
const text = builtIn("look:core/button:text");
const primary = builtIn("look:core/button:primary");

/** A block style the site made. */
const ghost: NamedClass = {
  id: "look-ghost",
  slug: "button-ghost",
  label: "Ghost",
  orderIndex: 10,
  blockType: "core/button",
  styles: { base: { base: { backgroundColor: "transparent" } } },
};

const issuesOf = (stored: readonly unknown[]) =>
  checkStoredClasses(stored, policy).issues;

describe("an override that only moves ★ or hides a built-in", () => {
  it("is kept: a comparison blind to the marks would drop it on save", () => {
    const starred = { ...outline, starred: true as const };
    const hidden = { ...text, hidden: true as const };
    expect(classOverrideOf(configured, [starred])).toEqual([starred]);
    expect(classOverrideOf(configured, [hidden])).toEqual([hidden]);
  });
});

describe("the stored ★ and hidden marks", () => {
  it("are accepted on block styles, built-in or the site's own", () => {
    // The control for every refusal below.
    expect(issuesOf([{ ...outline, starred: true }])).toEqual([]);
    expect(issuesOf([{ ...text, hidden: true }])).toEqual([]);
    expect(issuesOf([{ ...ghost, starred: true }])).toEqual([]);
  });

  it("are true or absent, never false or anything else", () => {
    expect(issuesOf([{ ...outline, starred: false }])).not.toEqual([]);
    expect(issuesOf([{ ...outline, starred: "yes" }])).not.toEqual([]);
    expect(issuesOf([{ ...text, hidden: false }])).not.toEqual([]);
  });

  it("refuse ★ on a block's own style, which is the default already", () => {
    expect(issuesOf([{ ...primary, starred: true }])).not.toEqual([]);
  });

  it("refuse either mark on a shared style, which belongs to no block type", () => {
    const card = { id: "c-card", slug: "card", orderIndex: 0, styles: {} };
    expect(issuesOf([{ ...card, starred: true }])).not.toEqual([]);
    expect(issuesOf([{ ...card, hidden: true }])).not.toEqual([]);
  });

  it("refuse a second ★ for one block type", () => {
    expect(
      issuesOf([
        { ...outline, starred: true },
        { ...ghost, starred: true },
      ])
    ).toEqual([
      'Only one block style per block type can be the default ★: "core/button" has 2.',
    ]);
  });
});

describe("a ★ on an override of a built-in", () => {
  const STAR_REFUSED =
    "classes[0] has a default ★ mark that cannot be used: it is true on a block style a block can pick, and absent otherwise.";

  it("is refused, by its mark, on the block's own style, its name left to the code", () => {
    // Everything that says what it is stated as the code states it, its name
    // left out: the rename check passes, and only the ★ is wrong.
    expect(
      issuesOf([
        {
          id: primary.id,
          slug: primary.slug,
          blockType: primary.blockType,
          isDefault: true,
          orderIndex: 0,
          styles: primary.styles,
          starred: true,
        },
      ])
    ).toEqual([STAR_REFUSED]);
  });

  it("is accepted on a style a block can pick, its name left to the code", () => {
    expect(
      issuesOf([
        {
          id: outline.id,
          slug: outline.slug,
          blockType: outline.blockType,
          orderIndex: 1,
          styles: outline.styles,
          starred: true,
        },
      ])
    ).toEqual([]);
  });
});

describe("a built-in block style's name", () => {
  it("can't be changed: a block or a plugin names it in code", () => {
    expect(issuesOf([{ ...text, label: "Link" }])).toEqual([
      'classes[0] is a built-in block style, "Link style", so it can\'t be renamed.',
    ]);
    expect(issuesOf([{ ...text, slug: "button-link" }])).not.toEqual([]);
  });

  it("reads as the code names it now where the site stored the name the code gave it before", () => {
    // A site that hid the Button's link style while it was named "Text"
    // stored the whole row, that name with it.
    const stored = { ...text, label: "Text", hidden: true as const };
    // Its next save is not refused as a rename.
    expect(issuesOf([stored])).toEqual([]);
    const merged = resolveSiteStyle(policy.defaults, {
      classes: [stored],
    }).classes?.find(entry => entry.id === text.id);
    // Shown under the code's name, its keys and its mark as stored.
    expect(merged).toMatchObject({
      id: text.id,
      slug: text.slug,
      blockType: text.blockType,
      label: "Link style",
      hidden: true,
    });
    // And what the editor saves back from that read is accepted, its keys
    // unchanged.
    const saved = classOverrideOf(configured, [merged as NamedClass]);
    expect(saved).toEqual([{ ...text, hidden: true }]);
    expect(issuesOf(saved)).toEqual([]);
  });

  it("CONTROL: still refuses a name the code never gave it", () => {
    expect(issuesOf([{ ...text, label: "Text link" }])).not.toEqual([]);
  });

  it("is kept while its styles are edited, and a site's own style may be renamed", () => {
    const edited = {
      ...text,
      styles: { base: { base: { color: "#123456" } } },
    };
    expect(issuesOf([edited])).toEqual([]);
    expect(issuesOf([{ ...ghost, label: "Ghost outline" }])).toEqual([]);
  });

  it("is not renamed by an override that leaves its name out: the code's name holds", () => {
    // As the image's own style is stored when only its styles change: its
    // slug, block type and own-style mark stated, its name left to the code.
    const square = builtIn("look:core/image:square");
    const styles = { base: { base: { color: "#123456" } } };
    const edit = {
      id: square.id,
      slug: square.slug,
      blockType: square.blockType,
      isDefault: true,
      orderIndex: 2,
      styles,
    };
    expect(issuesOf([edit])).toEqual([]);
    // And it stays the image's own style, named as the code names it.
    const merged = resolveSiteStyle(policy.defaults, {
      classes: [edit],
    }).classes?.find(entry => entry.id === square.id);
    expect(merged).toMatchObject({
      label: square.label,
      blockType: square.blockType,
      isDefault: true,
      styles,
    });
  });

  it("refuses an override that leaves out what the entry is, or states it differently", () => {
    // Its own-style mark or block type left out, a reader without the code's
    // defaults would take it for a shared style: they are stated.
    const square = builtIn("look:core/image:square");
    const styles = { base: { base: { color: "#123456" } } };
    const base = { id: square.id, slug: square.slug, orderIndex: 2, styles };
    expect(issuesOf([base])).not.toEqual([]);
    expect(issuesOf([{ ...base, blockType: square.blockType }])).not.toEqual(
      []
    );
    expect(
      issuesOf([{ ...base, blockType: square.blockType, isDefault: false }])
    ).not.toEqual([]);
    expect(
      issuesOf([
        { ...base, blockType: square.blockType, isDefault: true, label: "Box" },
      ])
    ).not.toEqual([]);
  });
});
