/**
 * What a transform may NOT do to the config it is handed.
 *
 * Both guards were documented and neither held. The mutation guard froze only
 * the outer object, so a transform reaching into `fields` changed the live
 * config in place and returned normally. And a transform could return a
 * different `slug`, which the caller ignored for the map key while passing the
 * renamed definition on — producing two entities claiming one slug, after the
 * collision check that would have caught it had already run.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../domains/i18n/per-language-storage";
import { runEntityTransforms } from "../entity-transforms";

function entity(slug: string, fields: Record<string, unknown>[]) {
  return {
    kind: "collection" as const,
    slug,
    source: "app",
    definition: { slug, fields },
  };
}

function contribution(transform: (definition: unknown) => unknown) {
  return {
    source: "@acme/fx",
    name: "@acme/fx",
    transforms: [{ target: "posts", kind: "collection" as const, transform }],
  };
}

/** The message a validation refusal carries, which is not its top-level one. */
function refusalOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    const data = (error as { publicData?: { errors?: { message: string }[] } })
      .publicData;
    return data?.errors?.[0]?.message ?? "";
  }
  return "";
}

describe("a transform that mutates instead of returning", () => {
  it("cannot push onto a NESTED array", () => {
    const original = entity("posts", [{ name: "title" }]);

    expect(() =>
      runEntityTransforms([original], [
        contribution(definition => {
          (definition as { fields: Record<string, unknown>[] }).fields.push({
            name: "sneaked",
          });
          return definition;
        }),
      ] as never)
    ).toThrow();

    // The live config is untouched either way: the transform is handed a copy.
    expect(original.definition.fields).toHaveLength(1);
  });

  it("cannot assign into a NESTED object", () => {
    const original = entity("posts", [{ name: "title" }]);

    expect(() =>
      runEntityTransforms([original], [
        contribution(definition => {
          (definition as { fields: { name: string }[] }).fields[0].name =
            "renamed";
          return definition;
        }),
      ] as never)
    ).toThrow();

    expect(original.definition.fields[0].name).toBe("title");
  });

  it("still accepts a transform that RETURNS a new definition", () => {
    // The control. A guard that rejected everything would satisfy both cases
    // above and break the feature.
    const result = runEntityTransforms([entity("posts", [{ name: "title" }])], [
      contribution(definition => ({
        ...(definition as object),
        fields: [
          ...(definition as { fields: unknown[] }).fields,
          // A whole field: the result is validated as a definition would be.
          { name: "added", type: "text" },
        ],
      })),
    ] as never);

    expect((result[0].definition as { fields: unknown[] }).fields).toHaveLength(
      2
    );
  });
});

describe("a Date in the entity a transform receives", () => {
  it("is a copy, so mutating it leaves the app's config as it was", () => {
    const at = new Date(0);
    const posts = {
      slug: "posts",
      kind: "collection" as const,
      definition: { slug: "posts", fields: [{ name: "at", defaultValue: at }] },
    };
    runEntityTransforms([posts], [
      contribution(definition => {
        const field = (definition as { fields: { defaultValue: Date }[] })
          .fields[0];
        field.defaultValue.setTime(5);
        return definition;
      }),
    ] as never);

    expect(at.getTime()).toBe(0);
  });
});

describe("a transform that renames the entity", () => {
  it("is refused, naming the slug it tried to become", () => {
    // Collisions are validated BEFORE transforms run, so renaming `posts` to
    // an existing `users` produced two entities claiming `users` with nothing
    // left to catch it.
    const message = refusalOf(() =>
      runEntityTransforms([entity("posts", []), entity("users", [])], [
        contribution(definition => ({
          ...(definition as object),
          slug: "users",
        })),
      ] as never)
    );

    expect(message).toContain("users");
    expect(message).toMatch(/not rename|remapEntities/i);
  });

  it.each([
    [
      "has no slug",
      (definition: unknown) => {
        const { slug: _dropped, ...rest } = definition as { slug: string };
        return rest;
      },
    ],
    [
      "sets the slug to undefined",
      (definition: unknown) => ({
        ...(definition as object),
        slug: undefined,
      }),
    ],
    [
      "sets a non-string slug",
      (definition: unknown) => ({
        ...(definition as object),
        slug: 7,
      }),
    ],
  ])("is refused when the definition it returns %s", (_case, change) => {
    // The registries and the schema pipeline key every entity by its slug, so
    // a definition without the declared one is not the entity at all.
    const message = refusalOf(() =>
      runEntityTransforms([entity("posts", [])], [
        contribution(change),
      ] as never)
    );

    expect(message).toContain('keep its slug "posts"');
  });

  it("allows a definition that keeps its slug", () => {
    // The control: reshaping is the whole point of the hook.
    const result = runEntityTransforms([entity("posts", [])], [
      contribution(definition => ({
        ...(definition as object),
        slug: "posts",
        label: "Posts",
      })),
    ] as never);

    expect((result[0].definition as { label?: string }).label).toBe("Posts");
  });
});

describe("a transform that adds an index", () => {
  afterEach(() => _resetPerLanguageStorage());

  const indexed = (field: string) =>
    contribution(definition => ({
      ...(definition as object),
      indexes: [{ fields: [field] }],
    }));
  const posts = () => entity("posts", [{ name: "account", type: "text" }]);

  // A site with such a plugin starts without the index, as one that declares
  // it itself does, so the start reports it with the configuration's other
  // problems rather than stopping here.
  it("is kept when the index names a text field kept per language", () => {
    setPerLanguageStorage(true);
    const result = runEntityTransforms([posts()], [
      indexed("account"),
    ] as never);

    expect(
      (result[0].definition as { indexes?: unknown[] }).indexes
    ).toHaveLength(1);
  });

  it("is refused when the index names no field", () => {
    setPerLanguageStorage(true);
    expect(
      refusalOf(() =>
        runEntityTransforms([posts()], [indexed("missing")] as never)
      )
    ).toContain('makes "posts" invalid');
  });
});
