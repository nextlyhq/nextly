/**
 * Moving a field by key: Alt+Up and Alt+Down past the field beside it, and out
 * of its container at either end; Alt+Left out of its container, Alt+Right into
 * the container right above it. Each move asks the move rule, is announced in
 * the outline's live region, and leaves focus on the field it moved.
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { MoveContext } from "@admin/lib/builder/move-rule";

import type { BuilderField } from "../../types";

import {
  nestedFixtureBlockCatalogs,
  nestedFixtureFieldGroups,
  nestedFixtureFields,
} from "../../__fixtures__/nested-fixture";
import { MoveHarness, newProbe, plain } from "./move-harness";

/** The rule's whole answer: what the keys do once values are kept across containers. */
const WHOLE: MoveContext = {
  entityReadOnly: false,
  surface: "collection",
  containerChanges: true,
};
/** What the Builder asks today. */
const TODAY: MoveContext = {
  entityReadOnly: false,
  surface: "collection",
};

const tree = (): BuilderField[] => [
  plain("title"),
  plain("details", { type: "group", fields: [plain("subtitle")] }),
  plain("body"),
];

const row = (name: string) => screen.getByTestId(`field-row-${name}`);

/** All the text a row's description names, from each element it points at. */
function described(element: HTMLElement): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map(id => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

/** The names at the top level and in Details, as a probe last saw them. */
function shape(fields: readonly BuilderField[]): string[] {
  return fields.map(field =>
    field.fields
      ? `${field.name}[${field.fields.map(f => f.name).join(",")}]`
      : field.name
  );
}

function setup(context: MoveContext) {
  const probe = newProbe();
  render(<MoveHarness initial={tree()} context={context} probe={probe} />);
  return { probe, user: userEvent.setup() };
}

/** The outline's live region says exactly `text` now. */
function says(text: string): void {
  const region = screen.getByText(text);
  expect(region).toHaveAttribute("aria-live", "polite");
}

describe("moving a field by key", () => {
  it("moves up, down, into and out by key", async () => {
    const { probe, user } = setup(WHOLE);
    row("body").focus();

    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(shape(probe.fields)).toEqual(["title", "details[subtitle,body]"]);

    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(shape(probe.fields)).toEqual(["title", "details[body,subtitle]"]);

    // Up from the first place in a container goes out, before it.
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(shape(probe.fields)).toEqual(["title", "body", "details[subtitle]"]);

    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(shape(probe.fields)).toEqual(["title", "details[subtitle]", "body"]);

    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    // Out goes to just after the container.
    expect(shape(probe.fields)).toEqual(["title", "details[subtitle]", "body"]);
    expect(probe.commits).toBe(6);
  });

  it("announces 'moved into …, position n of m' and keeps focus", async () => {
    const { user } = setup(WHOLE);
    row("body").focus();

    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    says("Moved Body into Details, position 2 of 2.");
    expect(document.activeElement).toBe(row("body"));

    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    says("Moved Body up, position 1 of 2.");
    expect(document.activeElement).toBe(row("body"));

    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    says("Moved Body out to the top level, position 3 of 3.");
    expect(document.activeElement).toBe(row("body"));
  });

  it("unfolds a folded container a field moves into, and focuses the field there", async () => {
    const { user } = setup(WHOLE);
    // Left on an open container folds it.
    row("details").focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.queryByTestId("field-row-subtitle")).toBeNull();

    row("body").focus();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    says("Moved Body into Details, position 2 of 2.");
    expect(document.activeElement).toBe(row("body"));
    expect(row("subtitle")).toBeInTheDocument();
  });

  it("says why when there is nowhere to go, and changes nothing", async () => {
    const { probe, user } = setup(WHOLE);
    row("title").focus();

    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    says("Title is already at the top level. Nothing moved.");
    // Above Title is nothing at all, so there is no container to enter.
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    says(
      "There is no container right above Title to move into. Nothing moved."
    );
    expect(probe.commits).toBe(0);
    expect(document.activeElement).toBe(row("title"));
  });

  it("says a refusal again when the same key is pressed again", async () => {
    const { user } = setup(WHOLE);
    row("title").focus();
    const region = () =>
      document.querySelector('[aria-live="polite"]')?.textContent ?? "";
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    const first = region();
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    // The same sentence, changed, so a screen reader says it again.
    expect(region()).not.toBe(first);
    expect(region().trim()).toBe(first.trim());
  });

  it("moves a saved field into a group today, its values moving with it", async () => {
    const { probe, user } = setup(TODAY);
    row("body").focus();

    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(shape(probe.fields)).toEqual(["title", "details[subtitle,body]"]);
    expect(probe.commits).toBe(1);
  });

  it("names the keys in a movable row's description", () => {
    setup(TODAY);
    expect(described(row("body"))).toMatch(
      /Alt\+Up and Alt\+Down move the field; Alt\+Left moves it out of its\s+container, Alt\+Right into the container above it/
    );
  });

  it("names the keys that open its actions once, though the row moves too", () => {
    setup(TODAY);
    const description = described(row("body"));
    expect(description.match(/Shift\+F10/g)).toHaveLength(1);
  });

  it("names the key that adds below it and the keys that open its actions", () => {
    setup(TODAY);
    const description = described(row("body"));
    expect(description).toContain("/ adds a field below it.");
    expect(description).toContain(
      "Shift+F10 or the menu key opens its actions."
    );
  });

  it.each([
    ["Shift+F10", "{Shift>}{F10}{/Shift}"],
    ["the menu key", "{ContextMenu}"],
  ])(
    "opens a row's actions with %s, named with the field's label",
    async (_, keys) => {
      const { user } = setup(TODAY);
      row("body").focus();
      await user.keyboard(keys);
      expect(
        await screen.findByRole("menu", { name: "Actions for Body" })
      ).toBeInTheDocument();
      // The "⋯" that opens it by pointer stays out of the tab order and away
      // from assistive technology: a button inside a tree row is an
      // interactive element nested in another, and the row's keys reach it.
      // Hidden from assistive technology, so found by its attributes: it
      // carries the name the open menu is labelled from.
      const trigger = document.querySelector(
        '[aria-haspopup="menu"][aria-label="Actions for Body"]'
      );
      expect(trigger?.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(trigger).toHaveAttribute("tabindex", "-1");
    }
  );

  it("names the add and menu keys on a row that cannot move, without the move keys", () => {
    // Read-only: the menu still opens, "/" adds nothing and nothing moves.
    const probe = newProbe();
    render(
      <MoveHarness
        initial={tree()}
        context={{ ...TODAY, entityReadOnly: true }}
        probe={probe}
      />
    );
    const description = described(row("body"));
    expect(description).toContain(
      "Shift+F10 or the menu key opens its actions."
    );
    expect(description).not.toContain("/ adds a field below it.");
    expect(description).not.toMatch(/Alt\+Up/);
  });

  it("says a registered block's row does not move, and moves nothing", async () => {
    const probe = newProbe();
    render(
      <MoveHarness
        initial={nestedFixtureFields()}
        context={WHOLE}
        fieldGroups={nestedFixtureFieldGroups()}
        blockCatalogs={nestedFixtureBlockCatalogs()}
        probe={probe}
      />
    );
    const user = userEvent.setup();
    const blockRow = document.querySelector<HTMLElement>(
      '[role="treeitem"][data-path^="body/"]'
    );
    expect(blockRow).not.toBeNull();
    blockRow?.focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    const region =
      document.querySelector('[aria-live="polite"]')?.textContent ?? "";
    expect(region).toMatch(
      /is declared in code, not a field of this entity, so it does not move\.$/
    );
    expect(region).not.toContain("field group");
    expect(probe.commits).toBe(0);
  });
});
