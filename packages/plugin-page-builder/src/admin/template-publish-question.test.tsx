// @vitest-environment jsdom
/**
 * The question asked before a collection's template is published, in each of
 * its states: what a first publish gives a page, what a later one changes,
 * no address yet and who can set it, and the dry run still out, refused or
 * failed. "Publish" is offered only on a number, or on a check that could not
 * be made, never while the check is out or where the site refuses.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TemplatePublishReach } from "../templates/template-actions-contract";

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({}));

const { TemplatePublishDialog } = await import("./template-publish-question");

afterEach(cleanup);

const REACH: TemplatePublishReach = {
  first: true,
  entries: 37,
  address: "/blog",
  storedAddress: null,
  mayManageRouting: false,
  singular: "Post",
  plural: "Posts",
  example: { title: "Hello world", path: "/blog/hello-world" },
};

function show(state: Parameters<typeof TemplatePublishDialog>[0]["state"]) {
  render(<TemplatePublishDialog state={state} onAnswer={() => {}} />);
  return screen.getByRole("alertdialog");
}

const publishButton = () => screen.getByRole("button", { name: "Publish" });

describe("the question before a template's publish", () => {
  it("on a first publish, says how many published posts get pages, where, with an example", () => {
    const dialog = show({
      kind: "reach",
      title: "Post template",
      reach: REACH,
    });
    expect(screen.getByText("Publish the Post template?")).toBeTruthy();
    expect(
      screen.getByText("37 published posts get pages at /blog/…")
    ).toBeTruthy();
    expect(dialog.textContent).toContain("For example, Hello world at");
    expect(screen.getByText("/blog/hello-world")).toBeTruthy();
    expect(
      screen.getByText("Drafts get their page when they're published.")
    ).toBeTruthy();
    expect(publishButton().hasAttribute("disabled")).toBe(false);
  });

  it("says one published post in the singular", () => {
    show({
      kind: "reach",
      title: "Post template",
      reach: { ...REACH, entries: 1 },
    });
    expect(
      screen.getByText("1 published post gets a page at /blog/…")
    ).toBeTruthy();
  });

  it("on a later publish, says how many posts the changes show on", () => {
    show({
      kind: "reach",
      title: "Post template",
      reach: { ...REACH, first: false, entries: 40 },
    });
    expect(screen.getByText("Changes show on 40 posts.")).toBeTruthy();
    expect(screen.queryByText(/get pages at/)).toBeNull();
  });

  it("with no address yet, says posts won't get pages, and that an admin can set it", () => {
    show({
      kind: "reach",
      title: "Post template",
      reach: { ...REACH, address: null },
    });
    expect(
      screen.getByText("Posts won't get pages until an address is set.")
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Someone with the “Manage template routing” permission can set it."
      )
    ).toBeTruthy();
    expect(screen.queryByText(/get pages at/)).toBeNull();
    expect(publishButton().hasAttribute("disabled")).toBe(false);
  });

  it("with no address yet, tells someone who may set it where", () => {
    show({
      kind: "reach",
      title: "Post template",
      reach: { ...REACH, address: null, mayManageRouting: true },
    });
    expect(
      screen.getByText("You can set it in the template's settings.")
    ).toBeTruthy();
  });

  it("with an unsaved address change, asks to save first, shows no count, and still offers Publish", () => {
    show({ kind: "unsaved", title: "Post template" });
    expect(
      screen.getByText(
        "You changed the address. Save first to see what publishing will do."
      )
    ).toBeTruthy();
    expect(screen.queryByText(/get pages at|Changes show on/)).toBeNull();
    expect(publishButton().hasAttribute("disabled")).toBe(false);
  });

  it("holds Publish while the dry run is out", () => {
    show({ kind: "checking", title: "" });
    expect(screen.getByRole("status").textContent).toContain(
      "Checking what publishing changes…"
    );
    expect(publishButton().hasAttribute("disabled")).toBe(true);
  });

  it("says the site's refusal and offers only Cancel", () => {
    show({
      kind: "refused",
      title: "Post template",
      refusals: ["A block's binding no longer fits."],
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "A block's binding no longer fits."
    );
    expect(publishButton().hasAttribute("disabled")).toBe(true);
  });

  it("still offers Publish where the check couldn't be made", () => {
    show({
      kind: "failed",
      title: "Post template",
      message: "What publishing changes couldn't be checked.",
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "couldn't be checked"
    );
    expect(publishButton().hasAttribute("disabled")).toBe(false);
  });
});
