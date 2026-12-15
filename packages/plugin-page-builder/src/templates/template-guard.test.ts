/**
 * The templates guard, judged one write at a time with its lookups stubbed:
 * the collections that may have a template, the refusal naming the template
 * already there, and a collection that does not move while it exists.
 *
 * That the unique index refuses a second template when two creates race past
 * the guard is a property of the database, proved on every dialect by
 * `__tests__/templates.integration.test.ts`.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { MAKE_TEMPLATE_CONTEXT } from "./entry-designs";
import {
  addressHolderProblem,
  collectionTemplatesReader,
  GUARDED_COLLECTIONS_CONTEXT,
  guardWrite,
  nameKeyOf,
  registerTemplateGuard,
  templateCollectionProblem,
  type NamedTemplate,
  type TemplateGuardSetup,
} from "./template-guard";
import { noPickServices } from "../__tests__/template-pick-services";

const POSTS = {
  slug: "posts",
  fields: [
    { name: "title", type: "text" },
    { name: "slug", type: "text" },
  ],
};

function setup(
  overrides: Partial<TemplateGuardSetup> = {}
): TemplateGuardSetup {
  return {
    templatesCollection: "templates",
    ownCollections: () => new Set(["pages", "templates", "components"]),
    readCollection: async slug => (slug === "posts" ? POSTS : null),
    holderOf: async () => null,
    templatesOf: async () => [],
    workingDraftTitleOf: async () => null,
    picks: noPickServices(),
    holdEntry: async () => true,
    entryExists: async (collection, id) =>
      collection === "posts" && id === "p1",
    declaredAddresses: new Map(),
    addressHolderOf: async () => null,
    ...overrides,
  };
}

async function refusalOf(run: () => Promise<unknown>): Promise<NextlyError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof NextlyError) return error;
    throw error;
  }
  throw new Error("the write was not refused");
}

function messagesOf(error: NextlyError): string[] {
  const listed = (error.publicData as { errors?: { message: string }[] })
    ?.errors;
  return listed === undefined
    ? [error.publicMessage]
    : listed.map(item => item.message);
}

describe("a new template", () => {
  it("is let through for a collection that may have one and has none", async () => {
    const holderOf = vi.fn(async () => null);
    const data: Record<string, unknown> = {
      title: "Post",
      collection: "posts",
    };
    await guardWrite(setup({ holderOf }), { operation: "create", data });
    expect(holderOf).toHaveBeenCalledWith("posts");
    expect(data).toEqual({ title: "Post", collection: "posts" });
  });

  it("is refused for a collection that already has one, naming it by title for a reader", async () => {
    const findByID = vi.fn(async () => ({ id: "t1" }));
    const error = await refusalOf(() =>
      guardWrite(
        setup({ holderOf: async () => ({ id: "t1", title: "Post page" }) }),
        {
          operation: "create",
          data: { title: "Second", collection: "posts" },
          user: { id: "u1" },
          req: { nextly: { findByID } },
        }
      )
    );
    expect(NextlyError.isConflict(error)).toBe(true);
    expect(error.publicMessage).toBe(
      'The collection "posts" already has a default template: "Post page" (t1). ' +
        "A collection has one default template; change that one, or make this one an alternate of it."
    );
    // Asked as the writer, so the title is shown only to someone who may read it.
    expect(findByID).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: "templates",
        id: "t1",
        overrideAccess: false,
        user: { id: "u1" },
      })
    );
  });

  it("names the existing one by id alone to someone who may not read it", async () => {
    const findByID = vi.fn(async () => {
      throw NextlyError.forbidden();
    });
    const error = await refusalOf(() =>
      guardWrite(
        setup({ holderOf: async () => ({ id: "t1", title: "Secret" }) }),
        {
          operation: "create",
          data: { title: "Second", collection: "posts" },
          user: { id: "u1" },
          req: { nextly: { findByID } },
        }
      )
    );
    expect(error.publicMessage).toContain("a template you cannot open (t1)");
    expect(error.publicMessage).not.toContain("Secret");
  });

  it("reads nothing inside a caller's transaction: a dry run's judging write goes to the index, any other is refused", async () => {
    const holderOf = vi.fn(async () => ({ id: "t1", title: "Post page" }));
    const readCollection = vi.fn(async () => POSTS);
    await guardWrite(setup({ holderOf, readCollection }), {
      operation: "create",
      data: { title: "Post", collection: "posts" },
      executor: {},
      context: { "pageBuilder.transferJudgement": true },
    });
    expect(holderOf).not.toHaveBeenCalled();
    expect(readCollection).not.toHaveBeenCalled();

    const error = await refusalOf(() =>
      guardWrite(setup({ holderOf, readCollection }), {
        operation: "create",
        data: { title: "Post", collection: "posts" },
        executor: {},
      })
    );
    expect(NextlyError.isValidation(error)).toBe(true);
    expect(readCollection).not.toHaveBeenCalled();
  });
});

describe("which collections may have a template", () => {
  const own = new Set(["pages", "templates"]);
  const records: Record<string, Record<string, unknown>> = {
    posts: POSTS,
    // Declared through the Schema Builder: its fields under the schema.
    runtime: {
      slug: "runtime",
      schemaDefinition: { fields: [{ name: "slug", type: "text" }] },
    },
    notes: { slug: "notes", fields: [{ name: "slug", type: "textarea" }] },
    // A plugin's private collection, as the registry records it: hidden,
    // with the slug field every code-first collection is given.
    bookkeeping: {
      slug: "bookkeeping",
      admin: { hidden: true },
      fields: [{ name: "slug", type: "text" }],
    },
  };
  const read = async (slug: string) => records[slug] ?? null;

  it("is any content collection with a slug text field", async () => {
    expect(await templateCollectionProblem("posts", read, own)).toBeNull();
    expect(await templateCollectionProblem("runtime", read, own)).toBeNull();
  });

  it("refuses the page builder's own, an unknown one, bookkeeping, and one with no slug text field", async () => {
    expect(await templateCollectionProblem("pages", read, own)).toBe(
      '"pages" belongs to the page builder, and its documents are not drawn with a template.'
    );
    expect(await templateCollectionProblem("ghosts", read, own)).toBe(
      'There is no collection "ghosts" to give a template.'
    );
    expect(await templateCollectionProblem("bookkeeping", read, own)).toBe(
      'The collection "bookkeeping" is kept out of the admin, so its entries are not drawn with a template.'
    );
    expect(await templateCollectionProblem("notes", read, own)).toBe(
      'The collection "notes" has no text field named "slug", so its entries ' +
        "have no address to be served at. Add one, then give it a template."
    );
  });

  it("is refused on the write, on the collection field", async () => {
    const error = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "create",
        data: { title: "Page", collection: "pages" },
      })
    );
    expect(NextlyError.isValidation(error)).toBe(true);
    expect(error.publicData).toEqual({
      errors: [
        {
          path: "collection",
          code: "NOT_TEMPLATABLE",
          message:
            '"pages" belongs to the page builder, and its documents are not drawn with a template.',
        },
      ],
    });
  });
});

describe("a saved template", () => {
  it("is let through when it leaves its collection alone", async () => {
    const holderOf = vi.fn(async () => null);
    for (const data of [{ title: "Renamed" }, { collection: "posts" }]) {
      await guardWrite(setup({ holderOf }), {
        operation: "update",
        data,
        originalData: { id: "t1", collection: "posts" },
      });
    }
    expect(holderOf).not.toHaveBeenCalled();
  });

  it("keeps its collection while that collection exists", async () => {
    const error = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "update",
        data: { collection: "articles" },
        originalData: { id: "t1", collection: "posts" },
      })
    );
    expect(messagesOf(error)).toEqual([
      "A template's collection cannot be changed while that collection exists. Create a template for the other collection instead.",
    ]);
  });

  it("may be pointed at another collection once its own is gone, judged as a new one", async () => {
    // `old-posts` was renamed to `posts`: the template it drew is repaired,
    // and is not named as its own rival.
    const holderOf = vi.fn(async () => ({ id: "t1", title: "Post page" }));
    await guardWrite(setup({ holderOf }), {
      operation: "update",
      data: { collection: "posts" },
      originalData: { id: "t1", collection: "old-posts" },
    });
    expect(holderOf).toHaveBeenCalledWith("posts");

    // Another template already draws the new collection: refused, naming it.
    const taken = await refusalOf(() =>
      guardWrite(
        setup({ holderOf: async () => ({ id: "t2", title: "Other" }) }),
        {
          operation: "update",
          data: { collection: "posts" },
          originalData: { id: "t1", collection: "old-posts" },
        }
      )
    );
    expect(NextlyError.isConflict(taken)).toBe(true);
    expect(taken.publicMessage).toContain("(t2)");

    // Nor while the collection it drew has alternates: they would be left
    // with no default, and the entries' picks of them with them.
    const alternated = await refusalOf(() =>
      guardWrite(
        setup({
          templatesOf: async collection =>
            collection === "old-posts"
              ? [
                  { id: "t1", title: "Post page", isDefault: true },
                  { id: "a1", title: "Post page · Featured", isDefault: false },
                ]
              : [],
        }),
        {
          operation: "update",
          data: { collection: "posts" },
          originalData: { id: "t1", collection: "old-posts" },
        }
      )
    );
    expect(messagesOf(alternated)).toEqual([
      'The collection "old-posts" has other templates beside this one. Delete them before pointing this template at another collection.',
    ]);

    // And it may not be pointed at one that cannot have a template.
    const refused = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "update",
        data: { collection: "pages" },
        originalData: { id: "t1", collection: "old-posts" },
      })
    );
    expect(NextlyError.isValidation(refused)).toBe(true);
  });
});

describe("an entry's own design", () => {
  const design = (extra: Record<string, unknown> = {}) => ({
    title: "Hello world design",
    entry: "posts/p1",
    entryCollection: "posts",
    entryId: "p1",
    ...extra,
  });

  it("is let through for an entry that exists, without asking for a collection's template", async () => {
    const holderOf = vi.fn(async () => ({ id: "t1", title: "Post page" }));
    await guardWrite(setup({ holderOf }), {
      operation: "create",
      data: design(),
    });
    expect(holderOf).not.toHaveBeenCalled();
  });

  it("is refused when it also names a collection", async () => {
    const refused = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "create",
        data: design({ collection: "posts" }),
      })
    );
    expect(messagesOf(refused)).toEqual([
      "An entry's own design serves its entry, not a collection: leave its collection out.",
    ]);
  });

  it("is refused when it gives its collection an empty value, which the unique index would hold", async () => {
    const refused = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "create",
        data: design({ collection: "" }),
      })
    );
    expect(refused.code).toBe("VALIDATION_ERROR");
  });

  it("is refused under a key its entry does not make", async () => {
    const refused = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "create",
        data: design({ entry: "posts/p2" }),
      })
    );
    expect(messagesOf(refused)[0]).toContain('"posts/p1"');
  });

  it("is refused for an entry that does not exist", async () => {
    const refused = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "create",
        data: design({ entry: "posts/p9", entryId: "p9" }),
      })
    );
    expect(messagesOf(refused)).toEqual([
      'The collection "posts" has no entry "p9" to give its own design.',
    ]);
  });

  it("keeps its entry, and a collection's template never becomes one", async () => {
    const moved = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "update",
        originalData: { id: "d1", ...design() },
        data: { entryId: "p2" },
      })
    );
    expect(moved.code).toBe("VALIDATION_ERROR");
    const turned = await refusalOf(() =>
      guardWrite(setup(), {
        operation: "update",
        originalData: { id: "t1", title: "Post page", collection: "posts" },
        data: { entry: "posts/p1" },
      })
    );
    expect(turned.code).toBe("VALIDATION_ERROR");
  });

  it("is refused when a field naming its entry is given an empty value", async () => {
    for (const field of ["entry", "entryCollection", "entryId"]) {
      const refused = await refusalOf(() =>
        guardWrite(setup(), {
          operation: "create",
          data: { title: "Post page", collection: "posts", [field]: "" },
        })
      );
      expect(refused.code).toBe("VALIDATION_ERROR");
      expect(
        (refused.publicData as { errors: { path: string }[] }).errors[0]?.path
      ).toBe(field);
    }
  });

  it("stores a cleared entry input as none, so a collection's template still saves", async () => {
    let guard: ((context: unknown) => unknown) | undefined;
    registerTemplateGuard(
      {
        hooks: {
          on: (_type, _collection, handler) => {
            guard = handler;
          },
        },
      },
      setup()
    );
    if (!guard) throw new Error("the guard was not registered");

    const written = await guard({
      operation: "create",
      data: {
        title: "Post page",
        collection: "posts",
        entry: "",
        entryCollection: "",
        entryId: "",
      },
    });

    expect(written).toEqual({
      title: "Post page",
      collection: "posts",
      entry: null,
      entryCollection: null,
      entryId: null,
    });
  });

  it("saves its design without its entry being judged again", async () => {
    const entryExists = vi.fn(async () => false);
    await guardWrite(setup({ entryExists }), {
      operation: "update",
      originalData: { id: "d1", ...design() },
      data: { title: "Renamed" },
    });
    expect(entryExists).not.toHaveBeenCalled();
  });
});

describe("a collection's template without its collection", () => {
  it("is refused, since only an own design leaves it empty", async () => {
    const refused = await refusalOf(() =>
      guardWrite(setup(), { operation: "create", data: { title: "Post" } })
    );
    expect(messagesOf(refused)).toEqual([
      "A template names the collection whose entries it draws.",
    ]);
  });
});

describe("what the guard leaves for the write's transaction", () => {
  /** The guard as registered, run on `hook`. */
  async function guarded(hook: Record<string, unknown>): Promise<unknown> {
    let guard: ((context: unknown) => unknown) | undefined;
    registerTemplateGuard(
      {
        hooks: {
          on: (_type, _collection, handler) => {
            guard = handler;
          },
        },
      },
      setup()
    );
    if (!guard) throw new Error("the guard was not registered");
    return guard(hook);
  }

  it("records the collections a create names, as it let them through", async () => {
    const shared: Record<string, unknown> = {};

    await guarded({
      operation: "create",
      data: { title: "Post page", collection: "posts", entryCollection: "" },
      context: shared,
    });

    expect(shared[GUARDED_COLLECTIONS_CONTEXT]).toEqual({
      collection: "posts",
      entryCollection: null,
      alternateOf: null,
    });
  });

  it("records the stored collection for an update that names none", async () => {
    const shared: Record<string, unknown> = {};

    await guarded({
      operation: "update",
      originalData: { id: "t1", title: "Post page", collection: "posts" },
      data: { title: "Renamed" },
      context: shared,
    });

    expect(shared[GUARDED_COLLECTIONS_CONTEXT]).toEqual({
      collection: "posts",
      entryCollection: null,
      alternateOf: null,
    });
  });

  it("records nothing for a write it refuses", async () => {
    const shared: Record<string, unknown> = {};

    await refusalOf(() =>
      guarded({
        operation: "create",
        data: { title: "Pages", collection: "pages" },
        context: shared,
      })
    );

    expect(shared).toEqual({});
  });
});

describe("an alternate template", () => {
  /** Posts' default and one alternate, as the collection's read lists them. */
  const POSTS_TEMPLATES: readonly NamedTemplate[] = [
    { id: "t1", title: "Jobs", isDefault: true },
    { id: "a1", title: "Jobs · Featured", isDefault: false },
  ];
  const withDefault = (overrides: Partial<TemplateGuardSetup> = {}) =>
    setup({
      holderOf: async () => ({ id: "t1", title: "Jobs" }),
      templatesOf: async collection =>
        collection === "posts" ? POSTS_TEMPLATES : [],
      ...overrides,
    });
  const alternate = (extra: Record<string, unknown> = {}) => ({
    title: "Jobs · Internship",
    alternateOf: "posts",
    ...extra,
  });

  it("is let through for a collection that has its default, under a name none of its templates has", async () => {
    const templatesOf = vi.fn(async () => POSTS_TEMPLATES);
    await guardWrite(withDefault({ templatesOf }), {
      operation: "create",
      data: alternate(),
    });
    expect(templatesOf).toHaveBeenCalledWith("posts");
  });

  it("is refused for a collection with no default yet, which every entry picking none is drawn with", async () => {
    const refused = await refusalOf(() =>
      guardWrite(setup(), { operation: "create", data: alternate() })
    );
    expect(messagesOf(refused)).toEqual([
      'The collection "posts" has no template yet. Give it its default template first; another template is an alternate to it.',
    ]);
  });

  it("is refused under a name one of the collection's templates has, whatever its case and spacing, naming it", async () => {
    for (const title of ["Jobs", " jobs · FEATURED "]) {
      const refused = await refusalOf(() =>
        guardWrite(withDefault(), {
          operation: "create",
          data: alternate({ title }),
        })
      );
      expect(refused.code).toBe("VALIDATION_ERROR");
      expect(messagesOf(refused)[0]).toMatch(
        /^The collection "posts" already has a template named "Jobs( · Featured)?"\. Give this one another name\.$/
      );
    }
  });

  it("is refused for a collection that may not have a template", async () => {
    const refused = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "create",
        data: alternate({ alternateOf: "pages" }),
      })
    );
    expect(messagesOf(refused)[0]).toContain("belongs to the page builder");
  });

  it("is refused when it also names its collection as the default does, or names an entry", async () => {
    const asDefault = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "create",
        data: alternate({ collection: "posts" }),
      })
    );
    expect(messagesOf(asDefault)).toEqual([
      "An alternate template names its collection as an alternate, not as the default: leave its collection out.",
    ]);
    const asDesign = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "create",
        data: alternate({
          entry: "posts/p1",
          entryCollection: "posts",
          entryId: "p1",
        }),
      })
    );
    expect(asDesign.code).toBe("VALIDATION_ERROR");
  });

  it("keeps its collection, and a default never becomes one", async () => {
    const moved = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: { id: "a1", ...alternate() },
        data: { alternateOf: "events" },
      })
    );
    expect(moved.code).toBe("VALIDATION_ERROR");
    const turned = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: { id: "t1", title: "Jobs", collection: "posts" },
        data: { collection: null, alternateOf: "posts" },
      })
    );
    expect(turned.code).toBe("VALIDATION_ERROR");
    const named = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: { id: "a1", ...alternate() },
        data: { collection: "posts" },
      })
    );
    expect(named.code).toBe("VALIDATION_ERROR");
  });

  it("is refused a rename to a name the collection's templates have, and kept under its own", async () => {
    const refused = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: { id: "a2", ...alternate() },
        data: { title: "Jobs" },
      })
    );
    expect(refused.code).toBe("VALIDATION_ERROR");
    // Its own name, or one only it has, is free: it is never its own rival.
    await guardWrite(withDefault(), {
      operation: "update",
      originalData: { id: "a1", ...alternate({ title: "Jobs · Featured" }) },
      data: { title: "jobs · featured" },
    });
  });

  it("keeps a default's name apart from its alternates' when the default is renamed", async () => {
    const refused = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: { id: "t1", title: "Jobs", collection: "posts" },
        data: { title: "Jobs · Featured" },
      })
    );
    expect(refused.code).toBe("VALIDATION_ERROR");
  });

  it("has no address of its own", () => {
    expect(addressHolderProblem(alternate())).toBe(
      "An alternate template has no address of its own: its entries are served at the address of the collection's default template."
    );
  });

  it("compares names trimmed, composed and without case", () => {
    expect(nameKeyOf(" Caf\u0065\u0301 · Featured ")).toBe(
      nameKeyOf("café · featured")
    );
    expect(nameKeyOf("Jobs")).not.toBe(nameKeyOf("Jobs · Featured"));
  });
});

describe("an own design made a template", () => {
  const design = {
    id: "d1",
    title: "Hello world design",
    entry: "posts/p1",
    entryCollection: "posts",
    entryId: "p1",
  };
  const conversion = {
    title: "Jobs · Hello",
    entry: null,
    entryCollection: null,
    entryId: null,
    alternateOf: "posts",
  };
  const withDefault = () =>
    setup({
      holderOf: async () => ({ id: "t1", title: "Jobs" }),
      templatesOf: async () => [{ id: "t1", title: "Jobs", isDefault: true }],
    });

  it("becomes an alternate of its entry's collection, by the action that makes it one", async () => {
    await guardWrite(withDefault(), {
      operation: "update",
      originalData: design,
      data: conversion,
      context: { [MAKE_TEMPLATE_CONTEXT]: true },
    });
  });

  it("is refused by any other write", async () => {
    const refused = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: design,
        data: conversion,
      })
    );
    expect(refused.code).toBe("VALIDATION_ERROR");
  });

  it("is refused as an alternate of another collection, or still naming its entry", async () => {
    const elsewhere = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: design,
        data: { ...conversion, alternateOf: "events" },
        context: { [MAKE_TEMPLATE_CONTEXT]: true },
      })
    );
    expect(messagesOf(elsewhere)).toEqual([
      "A design made a template becomes an alternate of its entry's own collection.",
    ]);
    const kept = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: design,
        data: { ...conversion, entryId: "p1" },
        context: { [MAKE_TEMPLATE_CONTEXT]: true },
      })
    );
    expect(kept.code).toBe("VALIDATION_ERROR");
  });

  it("is refused under a name the collection's templates have", async () => {
    const refused = await refusalOf(() =>
      guardWrite(withDefault(), {
        operation: "update",
        originalData: design,
        data: { ...conversion, title: "JOBS" },
        context: { [MAKE_TEMPLATE_CONTEXT]: true },
      })
    );
    expect(refused.code).toBe("VALIDATION_ERROR");
  });
});

describe("publishing a template's working draft", () => {
  const alternate = {
    id: "a1",
    title: "Jobs · Plain",
    alternateOf: "posts",
    collection: null,
    entry: null,
    status: "published",
  };
  const withRival = (draftTitle: string | null) =>
    setup({
      holderOf: async () => ({ id: "t1", title: "Jobs" }),
      templatesOf: async () => [
        { id: "t1", title: "Jobs", isDefault: true },
        { id: "a2", title: "Jobs · Featured", isDefault: false },
        { id: "a1", title: "Jobs · Plain", isDefault: false },
      ],
      workingDraftTitleOf: async () => draftTitle,
    });

  it("is refused where the draft renamed it to a name another template took since", async () => {
    const refused = await refusalOf(() =>
      guardWrite(withRival("jobs · featured"), {
        operation: "update",
        originalData: alternate,
        data: { status: "published" },
      })
    );
    expect(messagesOf(refused)).toEqual([
      'The collection "posts" already has a template named "Jobs · Featured". Give this one another name.',
    ]);
  });

  it("goes ahead where the draft keeps its name, renames it to a free one, or none waits", async () => {
    for (const draftTitle of ["Jobs · Plain", "Jobs · Bright", null]) {
      await guardWrite(withRival(draftTitle), {
        operation: "update",
        originalData: alternate,
        data: { status: "published" },
      });
    }
  });
});

describe("restoring an earlier version of a design made a template", () => {
  it("keeps the row an alternate of its collection, not the own design the version was", async () => {
    let guard: ((context: unknown) => unknown) | undefined;
    registerTemplateGuard(
      {
        hooks: {
          on: (_type, _collection, handler) => {
            guard = handler;
          },
        },
      },
      setup({
        holderOf: async () => ({ id: "t1", title: "Jobs" }),
        templatesOf: async () => [{ id: "t1", title: "Jobs", isDefault: true }],
      })
    );
    if (!guard) throw new Error("the guard was not registered");
    const written = await guard({
      operation: "update",
      originalData: {
        id: "d1",
        title: "Jobs · Hello",
        alternateOf: "posts",
        entry: null,
        entryCollection: null,
        entryId: null,
      },
      // A version from before the conversion, restored whole.
      data: {
        title: "Jobs · Hello",
        alternateOf: null,
        entry: "posts/p1",
        entryCollection: "posts",
        entryId: "p1",
        content: { kind: "template", nodes: [] },
      },
    });
    expect(written).toMatchObject({
      alternateOf: "posts",
      entry: null,
      entryCollection: null,
      entryId: null,
      content: { kind: "template", nodes: [] },
    });
  });

  it("still refuses an alternate pointed at another collection's entry", async () => {
    const refused = await refusalOf(() =>
      guardWrite(
        setup({ holderOf: async () => ({ id: "t1", title: "Jobs" }) }),
        {
          operation: "update",
          originalData: { id: "d1", title: "x", alternateOf: "posts" },
          data: {
            entry: "events/e1",
            entryCollection: "events",
            entryId: "e1",
          },
        }
      )
    );
    expect(refused.code).toBe("VALIDATION_ERROR");
  });
});

describe("a collection's templates, as the guard reads them", () => {
  it("are read a page at a time, so a name past the first page is still seen", async () => {
    const rows = Array.from({ length: 700 }, (_, at) => ({
      id: `a${String(at)}`,
      title: `Jobs ${String(at)}`,
      alternateOf: "posts",
    }));
    const listEntries = vi.fn(
      async (
        _slug: string,
        options: { pagination: { limit: number; page?: number } }
      ) => {
        // Clamped to 500 rows, as core's own read clamps a page.
        const size = Math.min(options.pagination.limit, 500);
        const start = ((options.pagination.page ?? 1) - 1) * size;
        return { data: rows.slice(start, start + size) };
      }
    );
    const read = collectionTemplatesReader({ listEntries }, "templates");
    const templates = await read("posts");
    expect(templates).toHaveLength(700);
    expect(templates.some(template => template.title === "Jobs 650")).toBe(
      true
    );
  });

  it("read only the columns a name is judged by, never a design's document", async () => {
    const listEntries = vi.fn(
      async (_slug: string, _options: Record<string, unknown>) => ({
        data: [{ id: "t1", title: "Jobs", collection: "posts" }],
      })
    );
    await collectionTemplatesReader({ listEntries }, "templates")("posts");
    expect(listEntries.mock.calls[0]?.[1]).toMatchObject({
      select: { id: true, title: true, collection: true, alternateOf: true },
    });
    expect(
      Object.keys(
        (listEntries.mock.calls[0]?.[1] as { select: object }).select
      ).sort()
    ).toEqual(["alternateOf", "collection", "id", "title"]);
  });
});
