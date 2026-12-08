/**
 * Drawing the document's actions where each said it belongs.
 *
 * `document-actions.test` covers WHICH actions exist; this covers what becomes
 * of them. The two are apart because they fail differently — a correct action
 * list still misleads if the bar draws a menu item as a button, and a correct
 * bar draws the wrong set if the model is wrong.
 *
 * @module components/features/entries/EntryForm/__tests__/DocumentActionBar.test
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";

import {
  acceptContributions,
  DocumentActionBar,
  type ActionBinding,
} from "../DocumentActionBar";
import type { DocumentAction } from "../document-actions";

const ACTIONS: DocumentAction[] = [
  { id: "publish", label: "Publish changes", placement: "primary" },
  { id: "save", label: "Save", placement: "toolbar" },
  { id: "duplicate", label: "Duplicate", placement: "menu", group: "document" },
  {
    id: "unpublish",
    label: "Unpublish",
    placement: "menu",
    group: "danger",
    destructive: true,
  },
];

/** Every action wired, unless a case says otherwise. */
function allBound(
  over: Record<string, ActionBinding | undefined> = {}
): Record<string, ActionBinding | undefined> {
  return {
    publish: { onSelect: vi.fn() },
    save: { onSelect: vi.fn() },
    duplicate: { onSelect: vi.fn() },
    unpublish: { onSelect: vi.fn() },
    ...over,
  };
}

const button = (name: RegExp) => screen.queryByRole("button", { name });

describe("where each action ends up", () => {
  it("draws the leading action as a button and the menu ones as menu items", () => {
    render(<DocumentActionBar actions={ACTIONS} bindings={allBound()} />);

    expect(button(/^publish changes$/i)).toBeTruthy();
    expect(button(/^save$/i)).toBeTruthy();
    // The demotion that matters: Unpublish is no longer one slip from Publish.
    expect(button(/^unpublish$/i)).toBeNull();
    expect(button(/^duplicate$/i)).toBeNull();
    expect(button(/more actions/i)).toBeTruthy();
  });

  it("marks exactly one control as the leading one", () => {
    // The model guarantees one primary action; this is the half that guarantees
    // one primary CONTROL, which is a different claim about a different layer.
    const { container } = render(
      <DocumentActionBar actions={ACTIONS} bindings={allBound()} />
    );
    expect(container.querySelectorAll("[data-primary='true']").length).toBe(1);
  });

  it("opens the menu onto both groups, with a rule between them", async () => {
    /*
     * `userEvent` rather than `fireEvent`, because the menu is Radix and opens
     * on a pointer sequence rather than on a bare click — a plain click leaves
     * it closed and the assertions below would report the items as missing when
     * the menu simply never opened.
     */
    render(<DocumentActionBar actions={ACTIONS} bindings={allBound()} />);
    await userEvent.click(
      screen.getByRole("button", { name: /more actions/i })
    );

    const items = await screen.findAllByRole("menuitem");
    // Order is the contract: routine verbs first, destructive ones after.
    expect(items.map(item => item.textContent)).toEqual([
      "Duplicate",
      "Unpublish",
    ]);
    expect(screen.getByRole("separator")).toBeTruthy();
  });

  it("draws no rule when only one group has anything in it", async () => {
    /*
     * The control. A separator drawn unconditionally becomes a rule at the top
     * or bottom of the menu, which reads as a group whose items failed to
     * render — the same "something is missing here" the panel work was about.
     */
    render(
      <DocumentActionBar
        actions={ACTIONS}
        bindings={allBound({ unpublish: undefined })}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /more actions/i })
    );

    expect(await screen.findAllByRole("menuitem")).toHaveLength(1);
    expect(screen.queryByRole("separator")).toBeNull();
  });
});

describe("an action a host did not wire", () => {
  it("is not drawn at all", () => {
    /*
     * How an optional affordance disappears — a collection with no duplicate
     * handler — without the model needing to know which handlers a host passed.
     */
    render(
      <DocumentActionBar
        actions={ACTIONS}
        bindings={allBound({ duplicate: undefined, unpublish: undefined })}
      />
    );
    // Both menu entries were the only menu content, so the trigger goes too:
    // a menu button opening onto nothing is the empty-panel defect again.
    expect(button(/more actions/i)).toBeNull();
  });

  it("still draws the ones that ARE wired", () => {
    // The control. A bar that dropped everything would satisfy the case above.
    render(
      <DocumentActionBar
        actions={ACTIONS}
        bindings={allBound({ duplicate: undefined })}
      />
    );
    expect(button(/^publish changes$/i)).toBeTruthy();
    expect(button(/more actions/i)).toBeTruthy();
  });
});

describe("an action that cannot be used", () => {
  it("says why, from either kind of reason", () => {
    /*
     * Two sources, deliberately kept apart: the MODEL knows about permission
     * and document state, the BINDING knows about this instant — mid-submit,
     * invalid, nothing changed. Both must reach the control, or an author sees
     * a dead button with no explanation.
     */
    const withModelReason: DocumentAction[] = [
      {
        id: "publish",
        label: "Publish",
        placement: "primary",
        disabledReason: "You do not have permission to publish.",
      },
      { id: "save", label: "Save", placement: "toolbar" },
    ];
    render(
      <DocumentActionBar
        actions={withModelReason}
        bindings={{
          publish: { onSelect: vi.fn() },
          save: { onSelect: vi.fn(), disabledReason: "Nothing to save." },
        }}
      />
    );

    // The model's hold: the leading action stays focusable, described by why.
    const publish = screen.getByRole("button", { name: /^publish$/i });
    expect(publish).toBeEnabled();
    expect(publish).toHaveAccessibleDescription(/permission/i);

    const save = screen.getByRole("button", { name: /^save$/i });
    expect(save).toBeDisabled();
    expect(save.getAttribute("title")).toMatch(/nothing to save/i);
  });

  it("leaves a usable action enabled, titled with its own label", () => {
    // The control: a bar that disabled everything, or titled everything with a
    // reason, would satisfy the case above.
    render(<DocumentActionBar actions={ACTIONS} bindings={allBound()} />);
    const publish = screen.getByRole("button", { name: /^publish changes$/i });
    expect(publish).toBeEnabled();
    expect(publish.getAttribute("title")).toBe("Publish changes");
  });

  it("does not run when pressed", () => {
    const onSelect = vi.fn();
    render(
      <DocumentActionBar
        actions={[
          {
            id: "publish",
            label: "Publish",
            placement: "primary",
            disabledReason: "no",
          },
        ]}
        bindings={{ publish: { onSelect } }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps a held leading action enabled and visibly held, opening its reason when pressed", async () => {
    // A disabled control can be neither focused nor pressed, so its reason
    // would reach nobody on a keyboard or a touch screen.
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <DocumentActionBar
        actions={[
          {
            id: "publish",
            label: "Publish",
            placement: "primary",
            disabledReason: "Needs approval: In review, waiting for Editors",
          },
        ]}
        bindings={{ publish: { onSelect } }}
      />
    );
    const publish = screen.getByRole("button", { name: /^publish$/i });
    expect(publish).toBeEnabled();
    expect(publish).not.toHaveAttribute("aria-disabled");
    expect(publish).toHaveAttribute("data-held");
    expect(publish.querySelector("svg")).not.toBeNull();
    expect(publish).toHaveAccessibleDescription(
      "Needs approval: In review, waiting for Editors"
    );
    publish.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Needs approval: In review, waiting for Editors"
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps the same press as its hold lifts, closing the reason and then running", async () => {
    // The element a person has focused must not be swapped for another as
    // the review state arrives, or focus is lost under them.
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const held = {
      id: "publish",
      label: "Publish",
      placement: "primary" as const,
      disabledReason: "Checking the review…",
    };
    const { rerender } = render(
      <DocumentActionBar
        actions={[held]}
        bindings={{ publish: { onSelect } }}
      />
    );
    const press = screen.getByRole("button", { name: /^publish$/i });
    await user.click(press);
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Checking the review…"
    );

    const { disabledReason: _lifted, ...free } = held;
    rerender(
      <DocumentActionBar
        actions={[free]}
        bindings={{ publish: { onSelect } }}
      />
    );
    expect(screen.getByRole("button", { name: /^publish$/i })).toBe(press);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(press).not.toHaveAttribute("data-held");
    await user.click(press);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  describe("focus as a held press's reason closes", () => {
    const held = {
      id: "publish",
      label: "Publish",
      placement: "primary" as const,
      disabledReason: "Needs approval: In review, waiting for Editors",
    };

    it("comes back to the press when the reason is closed with Escape", async () => {
      // The reason is anchored to the press rather than triggered by it, so
      // nothing hands focus back unless the bar does: it would fall to the page.
      const user = userEvent.setup();
      render(
        <DocumentActionBar
          actions={[held]}
          bindings={{ publish: { onSelect: vi.fn() } }}
        />
      );
      const press = screen.getByRole("button", { name: /^publish$/i });
      press.focus();
      await user.keyboard("{Enter}");
      await screen.findByRole("dialog");
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(press).toHaveFocus();
    });

    it("comes back to the press when the hold lifts with the reason open", async () => {
      const user = userEvent.setup();
      const onSelect = vi.fn();
      const { rerender } = render(
        <DocumentActionBar
          actions={[held]}
          bindings={{ publish: { onSelect } }}
        />
      );
      const press = screen.getByRole("button", { name: /^publish$/i });
      press.focus();
      await user.keyboard("{Enter}");
      await screen.findByRole("dialog");
      const { disabledReason: _lifted, ...free } = held;
      rerender(
        <DocumentActionBar
          actions={[free]}
          bindings={{ publish: { onSelect } }}
        />
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      // The popover hands focus on as it unmounts, a tick after the close.
      await waitFor(() => expect(press).toHaveFocus());
    });

    it("stays where a person put it by pressing something else", async () => {
      // The control: a press that took focus back on every close would pull it
      // from the control the person just chose.
      const user = userEvent.setup();
      render(
        <>
          <DocumentActionBar
            actions={[held]}
            bindings={{ publish: { onSelect: vi.fn() } }}
          />
          <button type="button">Elsewhere</button>
        </>
      );
      const press = screen.getByRole("button", { name: /^publish$/i });
      await user.click(press);
      await screen.findByRole("dialog");
      const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
      await user.click(elsewhere);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(elsewhere).toHaveFocus();
    });
  });

  it("names the arrow for what it holds: publishing where it holds a way to publish, the document's actions where it holds none", () => {
    // A collection with no publish lifecycle leads with Save, and its arrow
    // holds the preview and the document's views: nothing that publishes.
    const { unmount } = render(
      <DocumentActionBar
        actions={[{ id: "save", label: "Save", placement: "primary" }]}
        bindings={{ save: { onSelect: vi.fn() } }}
        mainMenuItems={[
          { id: "preview-open", label: "Preview", onSelect: vi.fn() },
        ]}
      />
    );
    expect(
      screen.getByRole("button", { name: "More document actions" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "More ways to publish" })
    ).toBeNull();
    unmount();
    // Save leading over a way to publish (Schedule… on a clean live
    // document): the arrow holds publishing, and says so.
    const scheduled = render(
      <DocumentActionBar
        actions={[
          { id: "save", label: "Save", placement: "primary" },
          {
            id: "schedule-publish",
            label: "Schedule…",
            placement: "publish-menu",
          },
        ]}
        bindings={{
          save: { onSelect: vi.fn() },
          "schedule-publish": { onSelect: vi.fn() },
        }}
      />
    );
    expect(
      screen.getByRole("button", { name: "More ways to publish" })
    ).toBeInTheDocument();
    scheduled.unmount();
    // The control: where Publish leads, the arrow says so.
    render(
      <DocumentActionBar
        actions={[{ id: "publish", label: "Publish", placement: "primary" }]}
        bindings={{ publish: { onSelect: vi.fn() } }}
        mainMenuItems={[
          { id: "preview-open", label: "Preview", onSelect: vi.fn() },
        ]}
      />
    );
    expect(
      screen.getByRole("button", { name: "More ways to publish" })
    ).toBeInTheDocument();
  });

  it("draws a leading action refused for this instant disabled, with why", () => {
    // Nothing to save, a submit in flight: not a hold to explain, and the
    // press would do nothing a moment later either.
    render(
      <DocumentActionBar
        actions={[{ id: "save", label: "Save", placement: "primary" }]}
        bindings={{
          save: { onSelect: vi.fn(), disabledReason: "Nothing to save." },
        }}
      />
    );
    const save = screen.getByRole("button", { name: /^save$/i });
    expect(save).toBeDisabled();
    expect(save).not.toHaveAttribute("data-held");
    expect(save.getAttribute("title")).toBe("Nothing to save.");
  });

  it("draws a usable leading action without the held look", () => {
    // The control for the case above.
    render(<DocumentActionBar actions={ACTIONS} bindings={allBound()} />);
    const publish = screen.getByRole("button", { name: /^publish changes$/i });
    expect(publish).not.toHaveAttribute("data-held");
    expect(publish.querySelector("svg")).toBeNull();
  });
});

describe("running an action", () => {
  it("calls the binding the host supplied", () => {
    const publish = vi.fn();
    render(
      <DocumentActionBar
        actions={ACTIONS}
        bindings={allBound({ publish: { onSelect: publish } })}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^publish changes$/i }));
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe("a save that must submit rather than call back", () => {
  it("renders a submit button bound to the form", () => {
    /*
     * A collection with NO status column saves by submitting, with no intent
     * attached. Every save handler a host exposes carries one, and the draft
     * handler writes `status: "draft"` — a column such a collection does not
     * have — so routing it through a callback turns Create and Save into a
     * failing write. The control has always been a submit for that reason.
     */
    render(
      <DocumentActionBar
        actions={[{ id: "save", label: "Create", placement: "primary" }]}
        bindings={{
          save: { onSelect: vi.fn(), submitForm: "entry-form" },
        }}
      />
    );

    const create = screen.getByRole("button", { name: /^create$/i });
    expect(create.getAttribute("type")).toBe("submit");
    expect(create.getAttribute("form")).toBe("entry-form");
  });

  it("leaves an ordinary action a plain button that calls back", () => {
    // The control: a bar that submitted everything would satisfy the case
    // above and would submit the form on Publish, which has its own handler.
    const onSelect = vi.fn();
    render(
      <DocumentActionBar
        actions={[{ id: "publish", label: "Publish", placement: "primary" }]}
        bindings={{ publish: { onSelect } }}
      />
    );

    const publish = screen.getByRole("button", { name: /^publish$/i });
    expect(publish.getAttribute("type")).toBe("button");
    expect(publish.getAttribute("form")).toBeNull();
    fireEvent.click(publish);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe("a menu action an author may not use", () => {
  it("says why, where a pointer and a screen reader can both reach it", async () => {
    /*
     * The menu is the ONLY place a permission refusal is visible now that
     * Unpublish and Delete live there. A row that is grey and silent reads as
     * broken rather than as forbidden — which is the same complaint the whole
     * reason-bearing model exists to answer.
     */
    render(
      <DocumentActionBar
        actions={[
          { id: "save", label: "Save", placement: "primary" },
          {
            id: "unpublish",
            label: "Unpublish",
            placement: "menu",
            group: "danger",
            destructive: true,
            disabledReason: "You do not have permission to unpublish.",
          },
        ]}
        bindings={{
          save: { onSelect: vi.fn() },
          unpublish: { onSelect: vi.fn() },
        }}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /more actions/i })
    );

    const item = await screen.findByRole("menuitem", { name: /unpublish/i });
    expect(item.getAttribute("title")).toMatch(/permission/i);
    expect(item.getAttribute("aria-description")).toMatch(/permission/i);
  });

  it("shows the reason as TEXT, because a disabled row cannot be hovered", async () => {
    /*
     * The refusal has to be readable without hovering or focusing. A disabled
     * Radix item carries `pointer-events-none` and is skipped by the menu's
     * roving focus, so a `title` never opens and an `aria-description` on an
     * unfocusable row reaches nobody — which would leave the author with a grey
     * row and no way to find out what is wrong with it.
     */
    render(
      <DocumentActionBar
        actions={[
          { id: "save", label: "Save", placement: "primary" },
          {
            id: "unpublish",
            label: "Unpublish",
            placement: "menu",
            group: "danger",
            destructive: true,
            disabledReason: "You do not have permission to unpublish.",
          },
        ]}
        bindings={{
          save: { onSelect: vi.fn() },
          unpublish: { onSelect: vi.fn() },
        }}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /more actions/i })
    );

    const item = await screen.findByRole("menuitem", { name: /unpublish/i });
    expect(item.textContent).toContain("You do not have permission");
  });

  it("keeps a usable action's row to its label alone", async () => {
    // The control: rendering the reason unconditionally would put an empty or
    // stray second line under every usable action in the menu.
    render(
      <DocumentActionBar
        actions={[
          { id: "save", label: "Save", placement: "primary" },
          {
            id: "duplicate",
            label: "Duplicate",
            placement: "menu",
            group: "document",
          },
        ]}
        bindings={{
          save: { onSelect: vi.fn() },
          duplicate: { onSelect: vi.fn() },
        }}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /more actions/i })
    );

    const item = await screen.findByRole("menuitem", { name: /duplicate/i });
    expect(item.textContent).toBe("Duplicate");
  });

  it("leaves a usable menu action carrying no reason at all", async () => {
    // The control. Attributes attached unconditionally would satisfy the case
    // above while telling every author their available actions are refused.
    render(
      <DocumentActionBar
        actions={[
          { id: "save", label: "Save", placement: "primary" },
          {
            id: "duplicate",
            label: "Duplicate",
            placement: "menu",
            group: "document",
          },
        ]}
        bindings={{
          save: { onSelect: vi.fn() },
          duplicate: { onSelect: vi.fn() },
        }}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /more actions/i })
    );

    const item = await screen.findByRole("menuitem", { name: /duplicate/i });
    expect(item.getAttribute("title")).toBeNull();
    expect(item.getAttribute("aria-description")).toBeNull();
  });
});

describe("folding in a host's contributions", () => {
  const built: DocumentAction[] = [
    { id: "save", label: "Save", placement: "primary" },
    { id: "delete", label: "Delete", placement: "menu", group: "danger" },
  ];
  const builtDelete = vi.fn();
  const builtBindings = {
    save: { onSelect: vi.fn() },
    delete: { onSelect: builtDelete },
  };

  it("draws a contributed action, wired to the handler that came with it", async () => {
    const run = vi.fn();
    const { actions, bindings } = acceptContributions(built, builtBindings, [
      {
        action: {
          id: "add-to-release",
          label: "Add to release",
          placement: "menu",
          group: "document",
        },
        binding: { onSelect: run },
      },
    ]);
    render(<DocumentActionBar actions={actions} bindings={bindings} />);
    await userEvent.click(
      screen.getByRole("button", { name: /more actions/i })
    );

    const item = await screen.findByRole("menuitem", {
      name: /add to release/i,
    });
    fireEvent.click(item);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("tells a contributed action the document as the form holds it when it is chosen", async () => {
    // Read at the moment it is chosen, not when the editor drew: an edit
    // made after the last render is still the document the author sees.
    const chosen = vi.fn();
    let values: Record<string, unknown> = { title: "Saved title" };
    const { actions, bindings } = acceptContributions(
      built,
      builtBindings,
      [
        {
          action: {
            id: "add-to-release",
            label: "Add to release",
            placement: "menu",
            group: "document",
          },
          binding: { onSelect: chosen },
        },
      ],
      () => values
    );
    render(<DocumentActionBar actions={actions} bindings={bindings} />);
    values = { title: "Edited, not saved" };
    await userEvent.click(
      screen.getByRole("button", { name: /more actions/i })
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /add to release/i })
    );

    expect(chosen).toHaveBeenCalledWith({
      values: { title: "Edited, not saved" },
    });
  });

  it("leaves a built-in bound to its OWN handler when a contribution reuses its id", () => {
    /*
     * The substitution this exists to prevent, and the reason one function
     * decides both halves. If the action list drops the colliding contribution
     * while the binding map accepts it, the bar draws the model's Delete —
     * label, danger styling, permission reason and all — running somebody
     * else's handler. Nothing about that looks wrong on screen.
     */
    const impostor = vi.fn();
    const { actions, bindings } = acceptContributions(built, builtBindings, [
      {
        action: { id: "delete", label: "Delete everything", placement: "menu" },
        binding: { onSelect: impostor },
      },
    ]);

    expect(actions.filter(a => a.id === "delete")).toHaveLength(1);
    expect(bindings["delete"]?.onSelect).toBe(builtDelete);
    expect(bindings["delete"]?.onSelect).not.toBe(impostor);
  });

  it("leaves the built-in bindings alone when nothing is contributed", () => {
    // The control: a merge that rebuilt the map could drop a built-in binding,
    // and an action with no binding is not drawn at all.
    const { actions, bindings } = acceptContributions(built, builtBindings, []);
    expect(actions).toEqual(built);
    expect(bindings["delete"]?.onSelect).toBe(builtDelete);
    expect(bindings["save"]).toBeDefined();
  });
});

describe("a Publish the workflow holds, pressed", () => {
  const heldPublish = {
    id: "publish",
    label: "Publish",
    placement: "primary" as const,
    disabledReason: "Needs approval: In review, waiting for Editors",
    hold: {
      title: "Not approved yet",
      stage: {
        label: "In review",
        waitingFor: "Editors",
        enteredAt: null,
        dueAt: null,
      },
      unblock: "Anyone with the Editors role can approve it.",
    },
  };
  const withoutReview = {
    id: "publish-without-review",
    label: "Publish without review…",
    placement: "publish-menu" as const,
  };

  it("opens Ready to publish?, focus inside it and what blocks publishing said, then Escape hands focus back", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <DocumentActionBar
        actions={[heldPublish]}
        bindings={{ publish: { onSelect } }}
      />
    );
    const press = screen.getByRole("button", { name: /^publish$/i });
    expect(press).toHaveAttribute("aria-haspopup", "dialog");
    expect(press).toHaveAttribute("aria-expanded", "false");
    press.focus();
    await user.keyboard("{Enter}");
    const panel = await screen.findByRole("dialog", {
      name: "Ready to publish?",
    });
    // Focus is on the panel itself, so its name and what blocks publishing
    // are what a screen reader says first.
    await waitFor(() => expect(panel).toHaveFocus());
    expect(panel).toHaveAccessibleDescription(
      /One thing blocks publishing\..*Not approved yet.*Blocks publishing.*In review, waiting for Editors\..*Anyone with the Editors role can approve it\./
    );
    expect(press).toHaveAttribute("aria-expanded", "true");
    // Not the one-line reason beside the press: the panel replaces it.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(onSelect).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(press).toHaveFocus();
  });

  it("hands focus back to Publish from its Close", async () => {
    const user = userEvent.setup();
    render(
      <DocumentActionBar
        actions={[heldPublish]}
        bindings={{ publish: { onSelect: vi.fn() } }}
      />
    );
    const press = screen.getByRole("button", { name: /^publish$/i });
    await user.click(press);
    const panel = await screen.findByRole("dialog", {
      name: "Ready to publish?",
    });
    await user.click(within(panel).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(press).toHaveFocus());
  });

  it("closes once on a second press of Publish, handing focus back to it", async () => {
    // The panel is modal: a press on Publish while it is open is a press
    // outside it, which closes it, and must not open it again.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(
      <DocumentActionBar
        actions={[heldPublish]}
        bindings={{ publish: { onSelect: vi.fn() } }}
      />
    );
    const press = screen.getByRole("button", { name: /^publish$/i });
    await user.click(press);
    await screen.findByRole("dialog", { name: "Ready to publish?" });
    await user.click(press);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(press).toHaveFocus());
  });

  it("keeps Tab and Shift+Tab inside it, as a modal dialog does", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Before</button>
        <DocumentActionBar
          actions={[heldPublish, withoutReview]}
          bindings={{
            publish: { onSelect: vi.fn() },
            "publish-without-review": { onSelect: vi.fn() },
          }}
        />
        <button type="button">After</button>
      </>
    );
    screen.getByRole("button", { name: /^publish$/i }).focus();
    await user.keyboard("{Enter}");
    const panel = await screen.findByRole("dialog", {
      name: "Ready to publish?",
    });
    await waitFor(() => expect(panel).toHaveFocus());
    const footerClose = within(panel).getByRole("button", { name: "Close" });
    const headClose = within(panel).getByRole("button", {
      name: "Close Ready to publish?",
    });
    // Shift+Tab from where focus first lands goes round to the last control.
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(footerClose).toHaveFocus();
    // Tab from the last goes round to the first.
    await user.tab();
    expect(headClose).toHaveFocus();
  });

  it("has one control named Close, the other naming what it closes", async () => {
    const user = userEvent.setup();
    render(
      <DocumentActionBar
        actions={[heldPublish]}
        bindings={{ publish: { onSelect: vi.fn() } }}
      />
    );
    await user.click(screen.getByRole("button", { name: /^publish$/i }));
    const panel = await screen.findByRole("dialog", {
      name: "Ready to publish?",
    });
    expect(
      within(panel).getAllByRole("button", { name: "Close" })
    ).toHaveLength(1);
  });

  it("offers Publish without review… from the panel, where the menu holds it", async () => {
    const user = userEvent.setup();
    const skip = vi.fn();
    render(
      <DocumentActionBar
        actions={[heldPublish, withoutReview]}
        bindings={{
          publish: { onSelect: vi.fn() },
          "publish-without-review": { onSelect: skip },
        }}
      />
    );
    await user.click(screen.getByRole("button", { name: /^publish$/i }));
    const panel = await screen.findByRole("dialog", {
      name: "Ready to publish?",
    });
    await user.click(
      within(panel).getByRole("button", { name: "Publish without review…" })
    );
    expect(skip).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["docked", "below"],
    ["floating", "hanging"],
    ["sheet", "sheet"],
  ] as const)(
    "opens where the editor's width puts it: %s, %s",
    async (panelMode, where) => {
      const user = userEvent.setup();
      render(
        <DocumentActionBar
          actions={[heldPublish]}
          bindings={{ publish: { onSelect: vi.fn() } }}
          panelMode={panelMode}
        />
      );
      await user.click(screen.getByRole("button", { name: /^publish$/i }));
      const panel = await screen.findByRole("dialog", {
        name: "Ready to publish?",
      });
      expect(panel).toHaveAttribute("data-held-publish", where);
    }
  );
});

describe("an action waiting on the review state's re-read", () => {
  it("stays focusable and the same press, said busy, and runs nothing when pressed", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const free = {
      id: "publish",
      label: "Publish",
      placement: "primary" as const,
    };
    const { rerender } = render(
      <DocumentActionBar
        actions={[{ ...free, busy: true }]}
        bindings={{ publish: { onSelect } }}
      />
    );
    const press = screen.getByRole("button", { name: /^publish$/i });
    expect(press).toBeEnabled();
    expect(press).toHaveAttribute("aria-busy", "true");
    expect(press).toHaveAttribute("aria-disabled", "true");
    // Its words fade, not the control: on a phone the top bar lays its
    // controls over the trail, which a see-through control would show.
    expect(press).not.toHaveClass("opacity-50");
    expect(within(press).getByText("Publish")).toHaveClass("opacity-50");
    press.focus();
    await user.keyboard("{Enter}");
    await user.click(press);
    expect(onSelect).not.toHaveBeenCalled();
    expect(press).toHaveFocus();

    // The read lands: the same element runs.
    rerender(
      <DocumentActionBar
        actions={[free]}
        bindings={{ publish: { onSelect } }}
      />
    );
    expect(screen.getByRole("button", { name: /^publish$/i })).toBe(press);
    expect(press).not.toHaveAttribute("aria-busy");
    await user.click(press);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("holds a step beside the main action busy too", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <DocumentActionBar
        actions={[
          { id: "save", label: "Save", placement: "primary" },
          {
            id: "review-step:requestChanges",
            label: "Request changes…",
            placement: "toolbar",
            busy: true,
          },
        ]}
        bindings={{
          save: { onSelect: vi.fn() },
          "review-step:requestChanges": { onSelect },
        }}
      />
    );
    const step = screen.getByRole("button", { name: "Request changes…" });
    expect(step).toBeEnabled();
    expect(step).toHaveAttribute("aria-busy", "true");
    await user.click(step);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("a step beside the main action, on a phone", () => {
  const actions = [
    {
      id: "review-step:approve",
      label: "Approve",
      placement: "primary" as const,
    },
    {
      id: "review-step:requestChanges",
      label: "Request changes…",
      placement: "toolbar" as const,
    },
  ];
  const bindings = {
    "review-step:approve": { onSelect: vi.fn() },
    "review-step:requestChanges": { onSelect: vi.fn() },
  };

  it("is the first row of the main action's menu, so the bar keeps room for the rest", async () => {
    const user = userEvent.setup();
    render(
      <DocumentActionBar
        actions={actions}
        bindings={bindings}
        panelMode="sheet"
      />
    );
    expect(
      screen.queryByRole("button", { name: "Request changes…" })
    ).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "More ways to publish" })
    );
    const rows = await screen.findAllByRole("menuitem");
    expect(rows[0]).toHaveTextContent("Request changes…");
  });

  it("stays a button beside it on a wider screen, which is the control", () => {
    render(
      <DocumentActionBar
        actions={actions}
        bindings={bindings}
        panelMode="floating"
      />
    );
    expect(
      screen.getByRole("button", { name: "Request changes…" })
    ).toBeInTheDocument();
  });
});
