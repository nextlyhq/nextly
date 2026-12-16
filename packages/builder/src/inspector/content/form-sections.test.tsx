// @vitest-environment jsdom

/**
 * The Form's Content tab, as an author meets it: its Fields as rows to
 * open, drag and add to, and its After sending choice, with a form picked
 * from a fake provider starting on that form's own setting.
 *
 * @module form-sections.test
 */
import {
  clearBlocks,
  hasBlock,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { form } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ContentServices } from "./content-controls";
import type { EditorState } from "../../store/editor-state";
import { finishFieldEdit } from "../../store/field-edit";
import { moved, openAfterMove } from "./form-fields-control";
import { InspectorPanel } from "../inspector-panel";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

/** A page holding one Form with `props`, and an editor recording its writes. */
function mount(
  props: Record<string, unknown> = form.defaultProps as Record<string, unknown>,
  services?: ContentServices
) {
  if (!hasBlock(form.name)) {
    registerBlocks([form] as never, { source: "form-sections-test" });
  }
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "f", type: "core/form", version: 2, props } as BlockNode],
  } as BlockDocument;
  const editor = {
    document,
    selectedId: "f",
    selection: { ids: ["f"], primary: "f" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
  render(
    <InspectorPanel
      editor={editor}
      {...(services === undefined ? {} : { contentServices: services })}
    />
  );
  return editor;
}

/** The props the editor was last asked to write. */
function written(editor: {
  apply: ReturnType<typeof vi.fn>;
}): Record<string, unknown> {
  const op = editor.apply.mock.calls.at(-1)?.[0] as {
    patch: { props: Record<string, unknown> };
  };
  return op.patch.props;
}

/** Unfold the panel's section named `name`, as an author does. */
function unfold(name: string): void {
  const trigger = screen
    .getAllByRole("button", { name: new RegExp(`^${name}`) })
    .find(button => button.getAttribute("aria-expanded") === "false");
  if (trigger !== undefined) fireEvent.click(trigger);
}

const fieldsList = (): HTMLElement =>
  screen.getByRole("list", { name: "Fields" });

/** The panel on the form, its Fields unfolded: they come after Form. */
function mountFields(...form: Parameters<typeof mount>) {
  const editor = mount(...form);
  unfold("Fields");
  return editor;
}

describe("a Form's Fields", () => {
  it("lists a new form's Name, Email and Message, with their types and marks", () => {
    mountFields();
    const rows = within(fieldsList()).getAllByRole("listitem");
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringMatching(/^Name \*, required.*Text$/),
      expect.stringMatching(/^Email \*, required.*Email$/),
      expect.stringMatching(/^Message.*Long text$/),
    ]);
  });

  it("adds a field with '+ Add field', its name written as it is added", () => {
    const editor = mountFields();
    fireEvent.click(screen.getByRole("button", { name: "+ Add field" }));
    const fields = written(editor).fields as unknown[];
    expect(fields).toHaveLength(4);
    expect(fields[3]).toEqual({
      label: "New field",
      name: "new-field",
      type: "text",
    });
  });

  it("numbers each new field, so new rows can be told apart", () => {
    const base = (form.defaultProps as { fields: unknown[] }).fields;
    const added = (fields: unknown[]) => {
      const editor = mountFields({ fields });
      fireEvent.click(screen.getByRole("button", { name: "+ Add field" }));
      cleanup();
      return (written(editor).fields as { label: string; name: string }[]).at(
        -1
      );
    };
    const second = added([...base, { label: "New field", name: "new-field" }]);
    expect(second).toEqual({
      label: "New field 2",
      name: "new-field-2",
      type: "text",
    });
    const third = added([
      ...base,
      { label: "New field", name: "new-field" },
      { label: "New field 2", name: "new-field-2" },
    ]);
    expect(third?.label).toBe("New field 3");
    expect(third?.name).toBe("new-field-3");
  });

  it("keeps a field's name when its label is renamed, for a field stored without one", () => {
    const editor = mountFields({ fields: [{ label: "Email", type: "email" }] });
    fireEvent.click(screen.getByRole("button", { name: /^Email/ }));
    const label = screen.getByLabelText("Label");
    fireEvent.change(label, { target: { value: "Work email" } });
    fireEvent.blur(label);
    expect(written(editor).fields).toEqual([
      { label: "Work email", name: "email", type: "email" },
    ]);
  });

  it("moves each field with its own name, for fields of one label stored without one", () => {
    const editor = mountFields({
      fields: [{ label: "Email" }, { label: "Email" }],
    });
    const [first] = screen.getAllByRole("button", { name: "Move Email" });
    fireEvent.keyDown(first!, { key: "ArrowDown" });
    expect(
      (written(editor).fields as { name: string }[]).map(field => field.name)
    ).toEqual(["email-2", "email"]);
  });

  it("keeps a long unbroken label whole on hover", () => {
    const long = "W".repeat(300);
    mountFields({
      fields: [{ label: long, name: "long" }, { label: "Email" }],
    });
    const row = within(fieldsList()).getAllByRole("listitem")[0]!;
    const words = row.querySelector(".nx-form-fields__label");
    expect(words?.getAttribute("title")).toBe(long);
    // Cut within the row and reached by Tab: measured in the browser
    // (`builder-form-long-words.spec.ts`), since jsdom lays nothing out.
  });

  it("writes the name a field is sent under where the one stored is taken, so a move cannot swap them", () => {
    const editor = mountFields({
      fields: [
        { label: "Email", name: "email" },
        { label: "Work email", name: "email" },
      ],
    });
    const handle = screen.getByRole("button", { name: "Move Work email" });
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(
      (written(editor).fields as { name: string }[]).map(field => field.name)
    ).toEqual(["email-2", "email"]);
  });

  it("opens a field to edit its label, type and Required", () => {
    const editor = mountFields();
    fireEvent.click(screen.getByRole("button", { name: /^Message/ }));
    const label = screen.getByLabelText("Label");
    fireEvent.change(label, { target: { value: "Your question" } });
    fireEvent.blur(label);
    expect((written(editor).fields as unknown[])[2]).toEqual({
      label: "Your question",
      name: "message",
      type: "textarea",
    });
    fireEvent.click(screen.getByRole("switch", { name: "Required" }));
    expect((written(editor).fields as unknown[])[2]).toEqual({
      label: "Message",
      name: "message",
      type: "textarea",
      required: true,
    });
  });

  it("writes a label still being typed when the page is stored", () => {
    // Save pressed from the keyboard, focus still in the label: the label
    // is written as leaving it would write it.
    const editor = mountFields();
    fireEvent.click(screen.getByRole("button", { name: /^Message/ }));
    const label = screen.getByLabelText("Label");
    act(() => label.focus());
    fireEvent.change(label, { target: { value: "Your question" } });
    expect(editor.apply).not.toHaveBeenCalled();

    act(() => finishFieldEdit());
    expect((written(editor).fields as unknown[])[2]).toEqual({
      label: "Your question",
      name: "message",
      type: "textarea",
    });
  });

  it("offers every field type by the words an author knows", () => {
    mountFields();
    fireEvent.click(screen.getByRole("button", { name: /^Message/ }));
    fireEvent.click(screen.getByRole("combobox", { name: "Field type" }));
    expect(
      screen.getAllByRole("option").map(option => option.textContent)
    ).toEqual([
      "Text",
      "Email",
      "Phone",
      "Number",
      "Link",
      "Date",
      "Long text",
      "Dropdown",
      "Checkbox",
      "Choice",
    ]);
  });

  it("gives a Dropdown and a Choice a list of options to edit", () => {
    const editor = mountFields({
      fields: [{ label: "Size", type: "select", options: ["S", "M"] }],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Size/ }));
    const options = screen.getByRole("group", { name: "Options" });
    expect(
      within(options)
        .getAllByRole("textbox")
        .map(box => (box as HTMLInputElement).value)
    ).toEqual(["S", "M"]);
    fireEvent.click(
      within(options).getByRole("button", { name: "+ Add option" })
    );
    expect(
      (written(editor).fields as { options: string[] }[])[0]?.options
    ).toEqual(["S", "M", "Option 3"]);
  });

  it("shows the name each answer is sent under, made from its label and unique", () => {
    mountFields({ fields: [{ label: "Your email" }, { label: "Your email" }] });
    const names: string[] = [];
    for (const row of within(fieldsList()).getAllByRole("listitem")) {
      fireEvent.click(within(row).getByRole("button", { name: /^Your email/ }));
      const name = within(row).getByLabelText("Name sent with the form");
      names.push((name as HTMLInputElement).placeholder);
    }
    expect(names).toEqual(["your-email", "your-email-2"]);
  });

  it("moves a field by its handle, with the arrow keys", () => {
    const editor = mountFields();
    const handle = screen.getByRole("button", { name: "Move Email" });
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(
      (written(editor).fields as { label: string }[]).map(field => field.label)
    ).toEqual(["Email", "Name", "Message"]);
    expect(screen.getByRole("status").textContent).toBe(
      "Email moved to position 1 of 3."
    );
  });

  it("moves a field by dragging its handle onto another row", () => {
    const editor = mountFields();
    const rows = within(fieldsList()).getAllByRole("listitem");
    const handle = screen.getByRole("button", { name: "Move Message" });
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: "",
      dropEffect: "",
    };
    act(() => {
      fireEvent.dragStart(handle, { dataTransfer });
    });
    fireEvent.dragOver(rows[0]!, { dataTransfer });
    fireEvent.drop(rows[0]!, { dataTransfer });
    expect(
      (written(editor).fields as { label: string }[]).map(field => field.label)
    ).toEqual(["Message", "Name", "Email"]);
  });

  it("keeps the open field open when another field moves past it", () => {
    // [A, B, C] with B open; A moves after C: B is now first.
    expect(openAfterMove(1, 0, 2)).toBe(0);
    // The open field itself moves with its row.
    expect(openAfterMove(0, 0, 2)).toBe(2);
    // C moves before A: B, then second, is now third.
    expect(openAfterMove(1, 2, 0)).toBe(2);
    // A move that does not cross it leaves it where it was.
    expect(openAfterMove(0, 1, 2)).toBe(0);
    expect(openAfterMove(null, 1, 2)).toBeNull();
  });

  it("draws a stored field whose words are not text, rather than failing", () => {
    mountFields({
      fields: [{ label: 42 }, { label: "Email", type: 7 }] as never,
    });
    expect(within(fieldsList()).getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows the name an answer is sent under where the written one is taken", () => {
    mountFields({
      fields: [
        { label: "Email", name: "email" },
        { label: "Work email", name: "email" },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Work email/ }));
    expect(
      (screen.getByLabelText("Name sent with the form") as HTMLInputElement)
        .value
    ).toBe("email-2");
  });

  it("adds no field past the most a form draws, and says why beside the button", () => {
    mountFields({
      fields: Array.from({ length: 100 }, (_, index) => ({
        label: `F${index}`,
      })),
    });
    const add = screen.getByRole("button", {
      name: "+ Add field",
    }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    const note = screen.getByText("A form holds up to 100 fields.");
    expect(add.getAttribute("aria-describedby")).toBe(note.id);
  });

  it("says nothing of the limit below it", () => {
    mountFields();
    expect(screen.queryByText("A form holds up to 100 fields.")).toBeNull();
  });

  it("moves within the list, and never past either end", () => {
    expect(moved(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moved(["a", "b"], 1, 9)).toEqual(["a", "b"]);
    expect(moved(["a"], 3, 0)).toEqual(["a"]);
  });
});

describe("a Form's After sending", () => {
  it("offers Show a message and Go to a page, a message first, with its words", () => {
    mount();
    unfold("After sending");
    // Named for what it chooses, not the section's own title again.
    expect(
      screen.queryByRole("combobox", { name: "After sending" })
    ).toBeNull();
    // A menu beside its label, as with a picked form's three choices: the
    // two choices' words do not both fit beside the label at the panel's
    // default width, where buttons wrapped and cut "Show a message".
    expect(screen.queryByRole("radiogroup", { name: "Then" })).toBeNull();
    const trigger = screen.getByRole("combobox", { name: "Then" });
    expect(trigger.textContent).toContain("Show a message");
    fireEvent.click(trigger);
    expect(
      screen.getAllByRole("option").map(option => option.textContent)
    ).toEqual(["Show a message", "Go to a page"]);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    // Its own row, with what an empty one says.
    expect(screen.getByLabelText("Message")).toBeDefined();
    expect(
      screen.getByText(/Left empty, it says "Thanks, we got your message\."/)
    ).toBeDefined();
  });

  it("goes to a page through the shared link setting", () => {
    const editor = mount();
    unfold("After sending");
    fireEvent.click(screen.getByRole("combobox", { name: "Then" }));
    fireEvent.click(screen.getByRole("option", { name: "Go to a page" }));
    expect(written(editor).afterSending).toBe("page");
    cleanup();
    mount({ ...(form.defaultProps as object), afterSending: "page" });
    unfold("After sending");
    // The link control every linking block uses: a page of the site, or an
    // address.
    expect(
      screen.getByRole("button", {
        name: "Page: search pages or paste a link",
      })
    ).toBeDefined();
    expect(screen.queryByLabelText("Message")).toBeNull();
  });

  it("starts a picked form on its own setting, saying what it is", async () => {
    const describeForm = vi.fn(async () => ({
      afterSending: { kind: "page" as const },
    }));
    mount({ form: { provider: "acme", ref: "contact" } }, {
      describeForm,
    } as ContentServices);
    unfold("After sending");
    expect(describeForm).toHaveBeenCalledWith({
      provider: "acme",
      ref: "contact",
    });
    const trigger = screen.getByRole("combobox", { name: "Then" });
    expect(
      await within(trigger).findByText(
        "Use the form's own setting (Go to a page)"
      )
    ).toBeDefined();
  });
});

describe("a Form inside a component's own view", () => {
  it("keeps After sending's switch to expose it as a field of the component", async () => {
    const { formSectionBodies } = await import("./form-sections");
    const { inspectSelection } = await import("../inspector");
    registerBlocks([form] as never, { source: "form-sections-expose" });
    const document = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        { id: "f", type: "core/form", version: 2, props: {} } as BlockNode,
      ],
    } as BlockDocument;
    const inspection = inspectSelection(document, "f");
    const bodies = formSectionBodies({
      inspection: inspection!,
      stored: {},
      services: undefined,
      writable: () => true,
      onCommit: () => undefined,
      rowsOf: () => <></>,
      exposeOf: prop => <span data-testid="expose">{prop.name}</span>,
    });
    render(<>{bodies?.get("After sending")}</>);
    expect(screen.getByTestId("expose").textContent).toBe("afterSending");
  });
});
