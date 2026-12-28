/**
 * A template's copy inside a caller's transaction: the hook reads nothing
 * there, since a read would wait on the connection the transaction holds,
 * and still makes the copy a draft with no default role, address or entry of
 * its own. Outside one it reads the source and names the copy apart.
 *
 * The behaviour over a real instance is in
 * `__tests__/template-duplicate.integration.test.ts`; this file pins the
 * transaction case, which no route reaches today.
 */
import { describe, expect, it, vi } from "vitest";

import {
  registerTemplateCopies,
  type TemplateCopySetup,
} from "./template-copy";

const TEMPLATES = "templates";

/** The copy hook as registered, with the reads it was given. */
function registered() {
  let handler: ((context: unknown) => unknown) | undefined;
  const storedTemplate = vi.fn<TemplateCopySetup["storedTemplate"]>();
  const templatesOf = vi.fn<TemplateCopySetup["templatesOf"]>();
  registerTemplateCopies(
    {
      on: (_type, _collection, fn) => {
        handler = fn;
      },
    },
    { templatesCollection: TEMPLATES, storedTemplate, templatesOf }
  );
  return {
    run: (context: unknown) => handler?.(context),
    storedTemplate,
    templatesOf,
  };
}

/** A published alternate's copy as the core hands it to the hook. */
const PUBLISHED_ALTERNATE = {
  title: "Event page (Copy)",
  status: "published",
  alternateOf: "events",
  collection: null,
  address: "/somewhere",
};

describe("a template's copy", () => {
  it("is a draft with no role of its own inside a transaction, read from nothing", async () => {
    const { run, storedTemplate, templatesOf } = registered();

    const data = await run({
      operation: "create",
      collection: TEMPLATES,
      copiedFrom: { collection: TEMPLATES, id: "t1" },
      data: PUBLISHED_ALTERNATE,
      executor: {},
    });

    expect(data).toMatchObject({
      status: "draft",
      alternateOf: "events",
      collection: null,
      address: null,
      entry: null,
    });
    expect(storedTemplate).not.toHaveBeenCalled();
    expect(templatesOf).not.toHaveBeenCalled();
  });

  it("is left as it came where the create copies nothing", async () => {
    const { run } = registered();

    const data = await run({
      operation: "create",
      collection: TEMPLATES,
      data: PUBLISHED_ALTERNATE,
    });

    expect(data).toBeUndefined();
  });
});
