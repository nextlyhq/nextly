/**
 * When a draft waits for its address, and when a save gives it one. The
 * answer reads what is stored (an address, or none), never the shape of an
 * address: a typed address that looks generated is an address like any other.
 */
import { describe, expect, it } from "vitest";

import {
  addressSourceOnSave,
  createWaitsForAddress,
  namingText,
} from "../draft-address";

describe("namingText", () => {
  it("takes the first of the title and the name that holds text", () => {
    expect(namingText({ title: "Spring", name: "Name" })).toBe("Spring");
    expect(namingText({ title: "  ", name: "Name" })).toBe("Name");
    expect(namingText({ title: "", name: null })).toBeUndefined();
    expect(namingText({})).toBeUndefined();
  });
});

describe("createWaitsForAddress", () => {
  it("waits where an untitled draft keeps its title empty and has no name", () => {
    expect(createWaitsForAddress({ title: "" }, true)).toBe(true);
    expect(createWaitsForAddress({}, true)).toBe(true);
  });

  it("does not wait with a title or a name, or where the title is not kept empty", () => {
    expect(createWaitsForAddress({ title: "Spring" }, true)).toBe(false);
    expect(createWaitsForAddress({ title: "", name: "Spring" }, true)).toBe(
      false
    );
    expect(createWaitsForAddress({ title: "" }, false)).toBe(false);
  });

  it("does not wait on a create that publishes", () => {
    expect(
      createWaitsForAddress({ title: "", status: "published" }, true)
    ).toBe(false);
  });
});

describe("addressSourceOnSave", () => {
  const titled = { title: "Spring launch" };

  it("makes an address from the save's title for an entry stored with none", () => {
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { slug: null, title: "" },
        sent: titled,
      })
    ).toEqual({ title: "Spring launch", name: undefined });
  });

  it("reads the stored title where the save sends none, and the name where the title is empty", () => {
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { slug: null, title: "Stored title" },
        sent: { body: "x" },
      })
    ).toEqual({ title: "Stored title", name: undefined });
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { slug: null, title: "", name: "Stored name" },
        sent: { title: "" },
      })
    ).toEqual({ title: "", name: "Stored name" });
  });

  it("gives a publishing save an address even with no title or name", () => {
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { slug: null, title: "" },
        sent: { status: "published" },
        publishing: true,
      })
    ).toEqual({ title: "", name: undefined });
  });

  it("keeps a typed address shaped like a generated one", () => {
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { slug: "entry-1797311722158-4hehf5", title: "" },
        sent: titled,
      })
    ).toBeUndefined();
  });

  it("keeps any stored address, and one the save names itself", () => {
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { slug: "first-name", title: "First name" },
        sent: titled,
      })
    ).toBeUndefined();
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { slug: null, title: "" },
        sent: { ...titled, slug: "my-own" },
      })
    ).toBeUndefined();
  });

  it("does nothing with no title or name yet, without drafts, or where the address is not on the row", () => {
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { slug: null, title: "" },
        sent: { body: "x", slug: null },
      })
    ).toBeUndefined();
    expect(
      addressSourceOnSave({
        keepsStatus: false,
        stored: { slug: null, title: "" },
        sent: titled,
      })
    ).toBeUndefined();
    expect(
      addressSourceOnSave({
        keepsStatus: true,
        stored: { title: "" },
        sent: titled,
      })
    ).toBeUndefined();
  });
});
