/**
 * The pre-built auto-slug hook makes an address only where there is none to
 * keep. A saved address changes only when someone edits it, so an update
 * that carries a new title and leaves the slug out must not make one, which
 * the hook would otherwise do since the slug is absent from the update's data.
 */
import { describe, expect, it } from "vitest";

import { autoSlug } from "../prebuilt";

type Context = Parameters<typeof autoSlug.execute>[1];

const run = (
  operation: "create" | "update",
  data: Record<string, unknown>,
  overwriteExisting = false
) =>
  autoSlug.execute(
    { sourceField: "title", targetField: "slug", overwriteExisting },
    { collection: "posts", operation, data } as unknown as Context
  );

describe("the auto-slug hook", () => {
  it("makes an address from the title on create, in the title's own letters", async () => {
    expect(await run("create", { title: "ہمارے بارے میں" })).toEqual({
      title: "ہمارے بارے میں",
      slug: "ہمارے-بارے-میں",
    });
  });

  it("leaves a saved address alone when an update renames the title", async () => {
    expect(await run("update", { title: "About us" })).toEqual({
      title: "About us",
    });
  });

  it("makes one anew where an update clears it", async () => {
    expect(await run("update", { title: "About us", slug: "" })).toEqual({
      title: "About us",
      slug: "about-us",
    });
  });

  it("remakes it on every save only where the developer asks for that", async () => {
    expect(await run("update", { title: "About us" }, true)).toEqual({
      title: "About us",
      slug: "about-us",
    });
  });
});
