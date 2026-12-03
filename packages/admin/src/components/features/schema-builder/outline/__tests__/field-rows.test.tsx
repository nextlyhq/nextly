/**
 * The field rows' places to add, their Focus button and their width badge:
 * where each way of adding a field puts it, the Focus button a container row
 * shows without a hover, and a width change shown on the row at once.
 */
import { DndContext } from "@dnd-kit/core";
import { within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { JSX } from "react";
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import {
  judgeMove,
  moveDestinations,
  type MoveContext,
} from "@admin/lib/builder/move-rule";
import {
  buildOutline,
  type OutlineNode,
} from "@admin/lib/builder/outline/outline-model";

import { nestedFixtureFields } from "../../__fixtures__/nested-fixture";
import type { BuilderField } from "../../types";
import { Outline, type OutlineCallbacks } from "../Outline";
import { MoveHarness, newProbe, plain } from "./move-harness";

const WHOLE: MoveContext = {
  entityReadOnly: false,
  surface: "collection",
  containerChanges: true,
};

/** Two top-level rows, a group of two, and one more row after it. */
function fields(): BuilderField[] {
  return [
    plain("title"),
    plain("subtitle"),
    plain("details", {
      type: "group",
      fields: [plain("street"), plain("city")],
    }),
    plain("body"),
  ];
}

function setup(initial: BuilderField[] = fields()) {
  const probe = newProbe();
  render(<MoveHarness initial={initial} context={WHOLE} probe={probe} />);
  return { probe, user: userEvent.setup() };
}

const rowAt = (path: string) =>
  document.querySelector<HTMLElement>(`[role="treeitem"][data-path="${path}"]`);

async function chooseFromMenu(
  user: ReturnType<typeof userEvent.setup>,
  path: string,
  item: string
): Promise<void> {
  rowAt(path)?.focus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

describe("adding a field", () => {
  it("between two rows, before the lower one, in its own container", async () => {
    const { probe, user } = setup();
    // The "+" is clicked on its 24px target: the band around it takes the
    // pointer only within the gap.
    await user.click(screen.getByTestId("add-before-target-Subtitle"));
    await user.click(screen.getByTestId("add-before-target-City"));
    expect(probe.addsAt).toEqual([
      { beforeFieldId: "f-subtitle" },
      { parentFieldId: "f-details", beforeFieldId: "f-city" },
    ]);
  });

  it('gives the "+" between two rows a target of at least 24 by 24', () => {
    setup();
    // jsdom lays nothing out, so this reads the size classes that draw it.
    const target = screen.getByTestId("add-before-target-Subtitle");
    expect(target.className).toMatch(/(^|\s)h-6(\s|$)/);
    expect(target.className).toMatch(/(^|\s)w-6(\s|$)/);
    expect(target.className).toMatch(/pointer-events-auto/);
  });

  it("at the end of a container, and at the end of the top level", async () => {
    const { probe, user } = setup();
    await user.click(screen.getByTestId("add-inside-Details"));
    // The top level's end is the one "Add field here" a keyboard reaches.
    await user.click(screen.getByRole("button", { name: "Add field here" }));
    expect(probe.addsAt).toEqual([{ parentFieldId: "f-details" }, {}]);
  });

  it("above or below a row, from its menu, in the row's own container", async () => {
    const { probe, user } = setup();
    await chooseFromMenu(user, "details/city", "Add field above");
    await chooseFromMenu(user, "details/street", "Add field below");
    await chooseFromMenu(user, "details/city", "Add field below");
    await chooseFromMenu(user, "title", "Add field above");
    expect(probe.addsAt).toEqual([
      { parentFieldId: "f-details", beforeFieldId: "f-city" },
      { parentFieldId: "f-details", beforeFieldId: "f-city" },
      { parentFieldId: "f-details" },
      { beforeFieldId: "f-title" },
    ]);
  });

  it("is not offered above or below a read-only row", async () => {
    const { user } = setup(nestedFixtureFields());
    rowAt("meta/rating")?.focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await screen.findByRole("menu");
    expect(
      screen.queryByRole("menuitem", { name: "Add field above" })
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Add field below" })
    ).toBeNull();
  });
});

describe("a container row's Focus button", () => {
  it("is drawn on a container row only, and shows the container on its own", async () => {
    const { probe, user } = setup();
    expect(screen.queryByTestId("focus-title")).toBeNull();
    await user.click(screen.getByTestId("focus-details"));
    expect(
      screen.getByRole("navigation", { name: "Focus" })
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("treeitem").map(row => row.dataset.path)
    ).toEqual(["details/street", "details/city"]);
    // Focusing neither selects the row nor opens its settings.
    expect(probe.selectedId).toBeNull();
  });
});

describe("a nested container's Focus button", () => {
  const nested = () => [
    plain("details", {
      type: "group",
      fields: [plain("items", { type: "repeater", fields: [plain("note")] })],
    }),
  ];

  it("is drawn where Focus shows the container on its own", () => {
    render(<OutlineOf fields={nested()} />);
    expect(screen.getByTestId("focus-items")).toBeInTheDocument();
  });

  // Focus refuses a container whose parent's delete is pending, so its row
  // offers no Focus that would change nothing.
  it("is not drawn inside a container whose delete is pending", () => {
    const fields = nested();
    const [details] = buildOutline(fields, {
      entityReadOnly: false,
      fieldGroups: new Map(),
    });
    const deleted: OutlineNode = {
      ...details,
      pending: { marks: ["deleted"] },
    };
    render(<OutlineOf fields={fields} nodes={[deleted]} />);
    expect(screen.getByTestId("field-row-items")).toBeInTheDocument();
    expect(screen.queryByTestId("focus-items")).toBeNull();
    expect(screen.queryByTestId("focus-details")).toBeNull();
  });
});

/** The outline drawn straight from `fields`, as the page draws it after any change. */
function OutlineOf({
  fields,
  nodes = buildOutline(fields, {
    entityReadOnly: false,
    fieldGroups: new Map(),
  }),
}: {
  fields: BuilderField[];
  /** The rows, where a test marks them; by default the fields' own. */
  nodes?: OutlineNode[];
}): JSX.Element {
  const callbacks: OutlineCallbacks = {
    select: vi.fn(),
    addAt: vi.fn(),
    duplicate: vi.fn(),
    remove: vi.fn(),
    setHidden: vi.fn(),
    openFieldGroup: vi.fn(),
    fields,
    judgeMove: (id, target) => judgeMove(fields, id, target, WHOLE),
    moveDestinations: id => moveDestinations(fields, id, WHOLE),
    commitMove: vi.fn(),
  };
  return (
    <DndContext>
      <Outline
        kind="collection"
        nodes={nodes}
        systemFields={[]}
        errors={new Map()}
        foldKey="test:field-rows"
        selectedId={null}
        readOnly={false}
        callbacks={callbacks}
        renderPreview={() => null}
      />
    </DndContext>
  );
}

describe("a row's width badge", () => {
  it("follows a width change at once, and is gone at full width", () => {
    type Width = NonNullable<BuilderField["admin"]>["width"];
    const withWidth = (width?: Width) => [
      plain("title"),
      plain("subtitle", width ? { admin: { width } } : {}),
    ];
    const { rerender } = render(<OutlineOf fields={withWidth("50%")} />);
    const subtitle = () => within(rowAt("subtitle") as HTMLElement);
    expect(subtitle().getByText("50%")).toBeInTheDocument();
    expect(subtitle().getByText("half width")).toBeInTheDocument();

    rerender(<OutlineOf fields={withWidth("33%")} />);
    expect(subtitle().getByText("33%")).toBeInTheDocument();
    expect(subtitle().getByText("third width")).toBeInTheDocument();
    expect(subtitle().queryByText("50%")).toBeNull();

    rerender(<OutlineOf fields={withWidth("100%")} />);
    expect(subtitle().queryByText(/%$/)).toBeNull();
    expect(subtitle().queryByText(/width$/)).toBeNull();
  });
});
