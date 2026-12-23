import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalExtensionComposer } from "@lexical/react/LexicalExtensionComposer";
import { TablePlugin } from "@lexical/react/LexicalTablePlugin";
import { TableNode } from "@lexical/table";
import { $isLinkNode, TOGGLE_LINK_COMMAND } from "@lexical/link";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isTextNode,
  $nodesOfType,
  COMMAND_PRIORITY_CRITICAL,
  defineExtension,
  DRAGOVER_COMMAND,
  HISTORY_PUSH_TAG,
  PASTE_COMMAND,
  type AnyLexicalCommand,
  type Klass,
  type LexicalCommand,
  type LexicalEditor,
  type LexicalNode,
  type SerializedEditorState,
  type SerializedLexicalNode,
} from "lexical";
import type { RichTextFieldConfig } from "nextly/config";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { describe, it, expect, beforeAll, vi } from "vitest";

import { RichTextInput } from "./RichTextInput";
import { RICH_TEXT_NODES } from "./rich-text-kit";
import { VideoNode } from "./VideoNode";
import { ButtonLinkNode } from "./ButtonLinkNode";
import { ButtonGroupNode } from "./ButtonGroupNode";
import {
  RichTextTablePlugin,
  OPEN_TABLE_DIALOG_COMMAND,
} from "./RichTextTablePlugin";
import {
  RichTextVideoPlugin,
  OPEN_VIDEO_DIALOG_COMMAND,
} from "./RichTextVideoPlugin";
import {
  RichTextButtonLinkPlugin,
  OPEN_BUTTON_LINK_DIALOG_COMMAND,
} from "./RichTextButtonLinkPlugin";
import {
  RichTextButtonGroupPlugin,
  OPEN_BUTTON_GROUP_DIALOG_COMMAND,
} from "./RichTextButtonGroupPlugin";

// Lexical's selection and toolbar code touch DOM APIs jsdom does not
// implement — stub them so the editor can mount and re-render.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia =
    window.matchMedia ??
    (vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia);
});

const FIELD = {
  type: "richText",
  name: "body",
} as unknown as RichTextFieldConfig;

/** A serialized node's children, or none for a node that holds none. */
function serializedChildren(
  node: SerializedLexicalNode | undefined
): readonly SerializedLexicalNode[] {
  if (node === undefined || !("children" in node)) return [];
  return Array.isArray(node.children) ? node.children : [];
}

/** A minimal serialized Lexical document holding one paragraph of plain text. */
function doc(text: string): SerializedEditorState {
  return {
    root: {
      children: [
        {
          children: [
            {
              detail: 0,
              format: 0,
              mode: "normal",
              style: "",
              text,
              type: "text",
              version: 1,
            },
          ],
          direction: "ltr",
          format: "",
          indent: 0,
          type: "paragraph",
          version: 1,
        },
      ],
      direction: "ltr",
      format: "",
      indent: 0,
      type: "root",
      version: 1,
    },
  } as unknown as SerializedEditorState;
}

// Never retries in tests, so a plugin's failed background query cannot hang a run.
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

// Hand the mounted editor out to the test harness, so tests can dispatch each
// plugin's registered dialog command (the same command the toolbar trigger
// fires) and read the editor's node state to observe what a dialog inserted.
// `AnyLexicalCommand`, Lexical's alias for "a command of any payload": a
// command's payload type is invariant, so `LexicalCommand<unknown>` no longer
// accepts the `LexicalCommand<void>` dialog commands.
type Dispatcher = (command: AnyLexicalCommand, payload: unknown) => void;

function CommandBridgePlugin({
  onReady,
}: {
  onReady: (editor: LexicalEditor) => void;
}) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    onReady(editor);
  }, [editor, onReady]);
  return null;
}

/**
 * Form harness mirroring the entry/single editors: the editor is bound through RHF
 * `control`, and a locale switch arrives as `form.reset(...)` with another language's
 * value — the exact external-change path the editor must follow.
 */
function Harness({
  initial,
  readOnly = false,
  field = FIELD,
}: {
  initial: SerializedEditorState | null;
  readOnly?: boolean;
  field?: RichTextFieldConfig;
}) {
  const form = useForm<{ body: unknown }>({
    defaultValues: { body: initial },
  });
  // The editor's media plugins query the API and the toolbar renders inside
  // tooltips, so the harness supplies the same app-level providers the admin does.
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RichTextInput
          name="body"
          field={field}
          control={form.control}
          readOnly={readOnly}
        />
        <button onClick={() => form.reset({ body: doc("Cuerpo espanol") })}>
          switch-es
        </button>
        <button onClick={() => form.reset({ body: null })}>clear</button>
        {/* Another language whose stored value is byte-identical to what the
            editor shows, as a freshly seeded translation is: a reset, so
            react-hook-form hands the field a copy. */}
        <button
          onClick={() =>
            form.reset({ body: structuredClone(form.getValues("body")) })
          }
        >
          switch-identical
        </button>
        <button
          onClick={() => {
            // A corrupted stored value: parseable JSON, but not a Lexical document.
            form.reset({ body: { root: { type: "bogus-node-type" } } });
          }}
        >
          corrupt
        </button>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

describe("RichTextInput — external value sync", () => {
  it("renders the value present at mount", async () => {
    render(<Harness initial={doc("English body")} />);
    expect(await screen.findByText("English body")).toBeInTheDocument();
  });

  it("follows an external form reset to another language's content", async () => {
    const user = userEvent.setup();
    render(<Harness initial={doc("English body")} />);
    await screen.findByText("English body");

    // A locale switch resets the form with the other language's fetched value; the
    // editor must display it instead of keeping the first-mounted language.
    await user.click(screen.getByText("switch-es"));

    expect(await screen.findByText("Cuerpo espanol")).toBeInTheDocument();
    expect(screen.queryByText("English body")).not.toBeInTheDocument();
  });

  it("clears when the external value becomes empty", async () => {
    const user = userEvent.setup();
    render(<Harness initial={doc("English body")} />);
    await screen.findByText("English body");

    // An untranslated language has no stored value — the editor must show empty,
    // not the previous language's content.
    await user.click(screen.getByText("clear"));

    expect(screen.queryByText("English body")).not.toBeInTheDocument();
  });

  it("degrades to an empty document when the external value cannot be parsed", async () => {
    const user = userEvent.setup();
    render(<Harness initial={doc("English body")} />);
    await screen.findByText("English body");

    // A corrupted or version-mismatched stored value must not crash the editor
    // tree, and must not leave the previous document on screen (a save from that
    // screen would write the previous language's content into this one).
    await user.click(screen.getByText("corrupt"));

    // The whole document is empty — not just missing the previous content, but
    // holding nothing else either (no partial or garbled render of the bad value).
    // The contentEditable carries the field name as its accessible label.
    expect(screen.getByLabelText("body").textContent).toBe("");
    // The editor is still alive: a follow-up valid value loads normally.
    await user.click(screen.getByText("switch-es"));
    expect(await screen.findByText("Cuerpo espanol")).toBeInTheDocument();
  });
});

/** The editor RichTextInput mounted on `element`, its editable root. */
function editorOn(element: HTMLElement): LexicalEditor {
  const editor = (element as HTMLElement & { __lexicalEditor?: LexicalEditor })
    .__lexicalEditor;
  if (editor === undefined) throw new Error("no editor is mounted here");
  return editor;
}

/** Replace the document with one paragraph of `text`, as typing would. */
function typeText(editor: LexicalEditor, text: string): void {
  editor.update(
    () => {
      const paragraph = $createParagraphNode();
      paragraph.append($createTextNode(text));
      $getRoot().clear().append(paragraph);
    },
    { discrete: true }
  );
}

/**
 * Run `command` and commit what it changed before returning: a command sent
 * on its own commits on a later tick.
 */
function dispatchNow<T>(
  editor: LexicalEditor,
  command: LexicalCommand<T>,
  payload: T
): void {
  editor.update(() => void editor.dispatchCommand(command, payload), {
    discrete: true,
  });
}

/** Select the whole of the document's first text. */
function selectAll(editor: LexicalEditor): void {
  editor.update(
    () => {
      const text = $getRoot().getFirstDescendant();
      if ($isTextNode(text)) text.select(0, text.getTextContentSize());
    },
    { discrete: true }
  );
}

/**
 * Write `text`, select it, and paste `url` over it, as the clipboard hands a
 * paste to the editor. jsdom has no ClipboardEvent or DragEvent, and Lexical's
 * paste handlers know an event by its constructor's name, so stand-ins of
 * those names carry the text for the length of the paste.
 */
function pasteOverAll(editor: LexicalEditor, text: string, url: string): void {
  const Stub = {
    ClipboardEvent: class extends Event {
      constructor(
        readonly clipboardData: {
          types: string[];
          files: File[];
          items: DataTransferItem[];
          getData: (type: string) => string;
        }
      ) {
        super("paste");
      }
    },
  }.ClipboardEvent;
  vi.stubGlobal("ClipboardEvent", Stub);
  vi.stubGlobal("DragEvent", { DragEvent: class extends Event {} }.DragEvent);
  try {
    typeText(editor, text);
    selectAll(editor);
    dispatchNow(
      editor,
      PASTE_COMMAND,
      // The stand-in has the members the handlers read.
      new Stub({
        types: ["text/plain"],
        files: [],
        items: [],
        getData: type => (type === "text" || type === "text/plain" ? url : ""),
      }) as unknown as ClipboardEvent
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

/** Each link the document holds, by kind, address and text. */
function linksIn(
  editor: LexicalEditor
): { type: string; url: string; text: string }[] {
  return editor.getEditorState().read(() => {
    const found: { type: string; url: string; text: string }[] = [];
    const walk = (node: LexicalNode): void => {
      if ($isLinkNode(node)) {
        found.push({
          type: node.getType(),
          url: node.getURL(),
          text: node.getTextContent(),
        });
      }
      if ($isElementNode(node)) node.getChildren().forEach(walk);
    };
    walk($getRoot());
    return found;
  });
}

describe("RichTextInput — links made from addresses in the text", () => {
  it("links web and email addresses as they are typed, and stores them as links", async () => {
    render(<Harness initial={doc("")} />);
    const editor = editorOn(await screen.findByLabelText("body"));

    typeText(
      editor,
      "Meet at https://www.example.org/groups/open-source/ or www.example.com, mail me@example.com today"
    );

    expect(linksIn(editor)).toEqual([
      {
        type: "autolink",
        url: "https://www.example.org/groups/open-source/",
        text: "https://www.example.org/groups/open-source/",
      },
      {
        type: "autolink",
        url: "https://www.example.com",
        text: "www.example.com",
      },
      {
        type: "autolink",
        url: "mailto:me@example.com",
        text: "me@example.com",
      },
    ]);
    // What the form stores is the link node, which every renderer draws.
    const stored = JSON.stringify(editor.getEditorState().toJSON());
    expect(stored).toContain('"type":"autolink"');
  });

  it("makes no link by itself on a field whose toolbar leaves links out", async () => {
    render(
      <Harness
        initial={doc("")}
        field={{ ...FIELD, features: ["bold", "italic"] }}
      />
    );
    const editor = editorOn(await screen.findByLabelText("body"));

    typeText(
      editor,
      "Meet at https://www.example.org/groups/open-source/ today"
    );

    expect(linksIn(editor)).toEqual([]);
  });

  it("keeps an address the author unlinks as words, stored as the renderers read it", async () => {
    render(<Harness initial={doc("")} />);
    const editor = editorOn(await screen.findByLabelText("body"));
    typeText(editor, "see https://example.com/a today");

    // Select the linked address, then take the link off as the toolbar does.
    editor.update(
      () => {
        const link = $getRoot().getFirstDescendant()?.getNextSibling();
        const words = $isElementNode(link) ? link.getFirstChild() : null;
        if ($isTextNode(words)) words.select(0, words.getTextContentSize());
      },
      { discrete: true }
    );
    dispatchNow(editor, TOGGLE_LINK_COMMAND, null);

    // The node stays, marked unlinked, so typing does not link it again;
    // every renderer draws that as the words alone.
    // Read as the renderers read it, by property rather than by the order the
    // keys were written in: Lexical's generated serialization writes a node's
    // own properties before `type` and `version`, and no reader of the JSON
    // depends on that order. Every property and value is still asserted.
    const stored = editor.getEditorState().toJSON();
    const autolink = serializedChildren(stored.root.children[0]).find(
      child => child.type === "autolink"
    );
    expect(autolink).toMatchObject({
      type: "autolink",
      version: 1,
      rel: null,
      target: null,
      title: null,
      url: "https://example.com/a",
      isUnlinked: true,
    });
  });

  it("leaves text that is not an address as text", async () => {
    render(<Harness initial={doc("")} />);
    const editor = editorOn(await screen.findByLabelText("body"));

    typeText(editor, "Version 1.2 ships soon, see javascript:alert(1) nowhere");

    expect(linksIn(editor)).toEqual([]);
  });

  it("links selected text to an address pasted over it", async () => {
    render(<Harness initial={doc("")} />);
    const editor = editorOn(await screen.findByLabelText("body"));
    const url = "https://events.example.org/2026/builders-day";
    pasteOverAll(editor, "Hack day", url);

    expect(linksIn(editor)).toEqual([{ type: "link", url, text: "Hack day" }]);
  });

  it("makes no link of a paste on a field whose toolbar leaves links out", async () => {
    render(
      <Harness
        initial={doc("")}
        field={{ ...FIELD, features: ["bold", "italic"] }}
      />
    );
    const editor = editorOn(await screen.findByLabelText("body"));
    pasteOverAll(editor, "Hack day", "https://events.example.org/2026/");

    expect(linksIn(editor)).toEqual([]);
  });

  it("refuses to link text to a script address", async () => {
    render(<Harness initial={doc("")} />);
    const editor = editorOn(await screen.findByLabelText("body"));
    typeText(editor, "Hack day");

    selectAll(editor);
    dispatchNow(editor, TOGGLE_LINK_COMMAND, "javascript:alert(1)");
    expect(linksIn(editor)).toEqual([]);

    // The control: the same command links a web address.
    selectAll(editor);
    dispatchNow(editor, TOGGLE_LINK_COMMAND, "https://example.com/");
    expect(linksIn(editor)).toEqual([
      { type: "link", url: "https://example.com/", text: "Hack day" },
    ]);
  });
});

describe("RichTextInput — undo and redo", () => {
  it("offers Undo once there is an edit to take back, then Redo once it is taken back", async () => {
    render(<Harness initial={doc("Body copy")} />);
    const editable = await screen.findByLabelText("body");
    const editor = editorOn(editable);
    const bar = await screen.findByRole("toolbar", {
      name: /text formatting/i,
    });
    const undo = within(bar).getByRole("button", { name: "Undo" });
    const redo = within(bar).getByRole("button", { name: "Redo" });

    // The stored value is loaded without an undo step, so there is nothing
    // to take back yet. The answers come from the editor's history signals.
    expect(undo).toBeDisabled();
    expect(redo).toBeDisabled();

    // Tagged as its own undo step: the history merges an edit made within a
    // second of the change before it (here, the load) into that change, so
    // an untagged edit this soon after mounting leaves nothing to undo.
    editor.update(
      () => {
        const paragraph = $createParagraphNode();
        paragraph.append($createTextNode("Edited copy"));
        $getRoot().clear().append(paragraph);
      },
      { discrete: true, tag: HISTORY_PUSH_TAG }
    );
    await waitFor(() => expect(undo).toBeEnabled());
    expect(redo).toBeDisabled();

    fireEvent.click(undo);
    await waitFor(() => expect(redo).toBeEnabled());
    expect(undo).toBeDisabled();
    expect(editable.textContent).toBe("Body copy");
  });

  it("still forgets the history when another language's identical content arrives", async () => {
    render(<Harness initial={doc("Body copy")} />);
    const editable = await screen.findByLabelText("body");
    const editor = editorOn(editable);
    const bar = await screen.findByRole("toolbar", {
      name: /text formatting/i,
    });
    const undo = within(bar).getByRole("button", { name: "Undo" });

    editor.update(
      () => {
        const paragraph = $createParagraphNode();
        paragraph.append($createTextNode("Edited copy"));
        $getRoot().clear().append(paragraph);
      },
      { discrete: true, tag: HISTORY_PUSH_TAG }
    );
    // The control: the edit's own echo left its undo step in place.
    await waitFor(() => expect(undo).toBeEnabled());

    // A document in another language, even one whose content matches this
    // one exactly, is not an edit of it: an undo would carry this language's
    // previous content into it, and a save would store it there.
    fireEvent.click(screen.getByText("switch-identical"));
    await waitFor(() => expect(undo).toBeDisabled());
    expect(editable.textContent).toBe("Edited copy");
  });
});

describe("RichTextInput — while another field is edited", () => {
  /**
   * The editor beside another field whose every change draws the form again,
   * as the entry form is drawn again when a field's value changes.
   */
  function BesideAnotherField() {
    const form = useForm<{ body: unknown }>({
      defaultValues: { body: doc("Body copy") },
    });
    const [when, setWhen] = useState("");
    return (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RichTextInput name="body" field={FIELD} control={form.control} />
          <input
            aria-label="when"
            value={when}
            onChange={event => setWhen(event.target.value)}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
  }

  /** Whether the page's selection, where the next key goes, is in `element`. */
  const selectionIsIn = (element: HTMLElement): boolean =>
    element.contains(window.getSelection()?.anchorNode ?? null);

  it("leaves the focus in the other field when the form is drawn again", async () => {
    render(<BesideAnotherField />);
    const editable = await screen.findByLabelText("body");
    const editor = editorOn(editable);

    // The author has been in the body: the editor still holds the caret it
    // had there after the focus moves on, and would put it back, taking the
    // focus with it, on any update that touches its text.
    act(() => {
      editor.update(() => $getRoot().selectEnd(), { discrete: true });
    });
    const when = screen.getByLabelText<HTMLInputElement>("when");
    act(() => when.focus());
    // The controls: the editor still holds its caret, and the page's own
    // selection has left it for the other field.
    expect(editor.getEditorState().read(() => $getSelection())).not.toBeNull();
    expect(selectionIsIn(editable)).toBe(false);

    fireEvent.change(when, { target: { value: "2026-01-01" } });
    // The editor commits what a re-render asks of it in a microtask.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(when.value).toBe("2026-01-01");
    // Read off the page's selection as well as the focus: a browser focuses
    // an editable its selection is put into, and jsdom does not.
    expect(selectionIsIn(editable)).toBe(false);
    expect(when).toHaveFocus();
  });

  it("makes no update of its own after a paste, once another field is filled", async () => {
    render(<BesideAnotherField />);
    const editor = editorOn(await screen.findByLabelText("body"));
    fireEvent.change(screen.getByLabelText("when"), {
      target: { value: "2026-01-01" },
    });

    const updates: string[][] = [];
    const stop = editor.registerUpdateListener(({ tags }) => {
      updates.push([...tags]);
    });
    const article = Array.from(
      { length: 40 },
      (_, i) => `Paragraph ${i}, see https://example.com/${i} for more.`
    ).join("\n");
    pasteOverAll(editor, "Body copy", article);
    // Long enough for the form to take the paste in and draw the field again.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
    });
    stop();
    // The paste is the last thing the editor did. An update the redraw asked
    // for would follow it, be reported as an edit, and redraw the form again.
    expect(updates.at(-1)).toContain("paste");
  });
});

describe("RichTextInput — read-only", () => {
  it("offers the formatting toolbar while the field is editable", async () => {
    render(<Harness initial={doc("Body copy")} />);

    // The control for the negative below: without this, an absent toolbar in
    // the read-only case would be satisfied by a harness that renders no
    // toolbar under any circumstances.
    expect(
      await screen.findByRole("toolbar", { name: /text formatting/i })
    ).toBeInTheDocument();
  });

  it("renders no formatting toolbar when the field is read-only", async () => {
    render(<Harness initial={doc("Body copy")} readOnly />);

    // The content still has to be there — an absent toolbar proves nothing if
    // the editor failed to mount at all.
    expect(await screen.findByText("Body copy")).toBeInTheDocument();
    expect(
      screen.queryByRole("toolbar", { name: /text formatting/i })
    ).toBeNull();
  });
});

/** A stored document of one paragraph holding a link to each of `urls`. */
function docWithLinks(urls: readonly string[]): SerializedEditorState {
  const link = (url: string) => ({
    children: [
      {
        detail: 0,
        format: 0,
        mode: "normal",
        style: "",
        text: url,
        type: "text",
        version: 1,
      },
    ],
    direction: "ltr",
    format: "",
    indent: 0,
    rel: null,
    target: null,
    title: null,
    url,
    type: "link",
    version: 1,
  });
  return {
    root: {
      children: [
        {
          children: urls.map(link),
          direction: "ltr",
          format: "",
          indent: 0,
          type: "paragraph",
          version: 1,
        },
      ],
      direction: "ltr",
      format: "",
      indent: 0,
      type: "root",
      version: 1,
    },
  } as unknown as SerializedEditorState;
}

describe("RichTextInput — a stored link the browser cannot parse", () => {
  it("draws it as about:blank, and an ordinary link as written", async () => {
    // A stored document reaches the editor without passing the link dialog's
    // check: it is loaded as saved, by the API, an import or another client.
    // This `javascript:` address is built so the URL parser REFUSES it (an
    // authority with an impossible port), and Safari still runs some such
    // addresses. Lexical used to hand an address it could not parse to the
    // link's `href` unchanged; it now treats one it cannot verify as unsafe.
    const unparseable = "javascript://:99999999999/%0aalert(document.domain)";
    // The control: an address the parser accepts keeps its `href`, so the
    // first assertion cannot be met by a sanitiser that blanks every link.
    const ordinary = "https://example.com/a";
    const { container } = render(
      <Harness initial={docWithLinks([unparseable, ordinary])} />
    );
    await screen.findByText(ordinary);

    const hrefs = [...container.querySelectorAll("a")].map(anchor =>
      anchor.getAttribute("href")
    );
    expect(hrefs).toEqual(["about:blank", ordinary]);
  });
});

describe("RichTextInput — text dragged into the editor", () => {
  it("leaves a text drag's dragover uncancelled, so the browser's own drop inserts it", async () => {
    render(<Harness initial={doc("Body copy")} />);
    const editable = await screen.findByLabelText("body");
    const editor = editorOn(editable);

    // jsdom has no DragEvent, and Lexical reads a drag's transfer only from an
    // event whose class is named `DragEvent`: given anything else, its handler
    // throws before it decides whether to cancel, and this test would pass for
    // that reason alone. So the drag is a MouseEvent of that name, carrying a
    // transfer whose types say text, not files, as a selection dragged from
    // another page or application arrives.
    const DragEventForTest = class DragEvent extends MouseEvent {
      readonly dataTransfer: {
        types: string[];
        files: File[];
        items: DataTransferItem[];
      };
      constructor(type: string, init: MouseEventInit) {
        super(type, init);
        this.dataTransfer = { types: ["text/plain"], files: [], items: [] };
      }
    };
    vi.stubGlobal("DragEvent", DragEventForTest);
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    // The positive controls: the event reaches Lexical's drag handling, so an
    // uncancelled event cannot come from one nothing listened to, and the
    // editor reports no error, so it cannot come from a handler that threw.
    // The watcher returns false, leaving the event to the editor's handlers.
    let reachedEditor = false;
    const stopWatching = editor.registerCommand(
      DRAGOVER_COMMAND,
      () => {
        reachedEditor = true;
        return false;
      },
      COMMAND_PRIORITY_CRITICAL
    );
    const dragover = new DragEventForTest("dragover", {
      bubbles: true,
      cancelable: true,
    });
    // The editor's `onError` logs with this prefix; React's own warnings,
    // which also go to console.error, are not what this control is about.
    // Read before the spy is restored, which clears what it recorded.
    let editorErrors: unknown[][] = [];
    try {
      editable.dispatchEvent(dragover);
      editorErrors = reported.mock.calls.filter(([first]) =>
        String(first).startsWith("[RichTextInput] Lexical error")
      );
    } finally {
      stopWatching();
      reported.mockRestore();
      vi.unstubAllGlobals();
    }

    expect(reachedEditor).toBe(true);
    expect(editorErrors).toEqual([]);
    // Cancelling dragover tells the browser the page handles the drop itself,
    // so it skips its own editable drop (`beforeinput` `insertFromDrop`),
    // which is what inserts text dragged in from outside a Lexical editor:
    // with it cancelled, the drop silently inserted nothing.
    expect(dragover.defaultPrevented).toBe(false);
  });
});

describe("RichTextInput — insert dialogs shell characterization", () => {
  // The harness renders a real Lexical composer and opens each dialog by
  // dispatching its OPEN_* command — the same command the toolbar trigger
  // fires — so the dialogs themselves are exercised without coupling the
  // tests to toolbar layout or its icon buttons.
  function renderPluginHarness() {
    let dispatch: Dispatcher = () => {};
    let editorRef: LexicalEditor | null = null;
    const view = render(
      <TooltipProvider>
        <LexicalExtensionComposer
          // No `onError`: the extension default re-throws, so an editor error
          // fails the test rather than letting Lexical attempt recovery.
          extension={defineExtension({
            name: "DialogTestEditor",
            namespace: "DialogTestEditor",
            nodes: [...RICH_TEXT_NODES],
          })}
          // The harness renders its own ContentEditable below.
          contentEditable={null}
        >
          {/* Handles INSERT_TABLE_COMMAND the way the real editor does, so
              the dialog's submit actually inserts a table into the composer.
              The editable gives the insert a selection to anchor to. */}
          <TablePlugin />
          <ContentEditable />
          <RichTextTablePlugin />
          <RichTextVideoPlugin />
          <RichTextButtonLinkPlugin />
          <RichTextButtonGroupPlugin />
          <CommandBridgePlugin
            onReady={editor => {
              editorRef = editor;
              // jsdom fires no real selection events, so seed one in editor
              // state — a table insert needs a selection to anchor to.
              editor.update(() => {
                $getRoot().selectEnd();
              });
              dispatch = (cmd, payload) => editor.dispatchCommand(cmd, payload);
            }}
          />
        </LexicalExtensionComposer>
      </TooltipProvider>
    );

    // Reading node state through the editor (rather than the DOM) keeps the
    // assertion about what the dialog INSERTED, independent of any renderer.
    const nodeCount = (nodeType: Klass<LexicalNode>): number =>
      editorRef?.getEditorState().read(() => $nodesOfType(nodeType).length) ??
      0;

    return {
      ...view,
      nodeCount,
      openTable: () => dispatch(OPEN_TABLE_DIALOG_COMMAND, undefined),
      openVideo: () => dispatch(OPEN_VIDEO_DIALOG_COMMAND, undefined),
      openButtonLink: () =>
        dispatch(OPEN_BUTTON_LINK_DIALOG_COMMAND, undefined),
      openButtonGroup: () =>
        dispatch(OPEN_BUTTON_GROUP_DIALOG_COMMAND, undefined),
    };
  }

  describe("Table dialog", () => {
    it("opens, resets on cancel, reports validation error, and submits with Enter", async () => {
      const { openTable, nodeCount } = renderPluginHarness();

      // Give the insert a selection to anchor to, as a user clicking into the
      // field would; without it a table insert has nowhere to land.
      fireEvent.focus(screen.getByRole("textbox"));

      openTable();
      expect(
        await screen.findByRole("heading", { name: "Add table" })
      ).toBeInTheDocument();
      const rowsInput = screen.getByLabelText(/^rows/i);
      const colsInput = screen.getByLabelText(/^columns/i);
      expect(rowsInput).toHaveValue(3);
      expect(colsInput).toHaveValue(3);

      // Cancel closes and resets
      fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
      expect(
        screen.queryByRole("heading", { name: "Add table" })
      ).not.toBeInTheDocument();

      // Re-open: invalid row count -> validation error
      openTable();
      const rowsInput2 = await screen.findByLabelText(/^rows/i);
      fireEvent.change(rowsInput2, { target: { value: "0" } });
      fireEvent.click(screen.getByRole("button", { name: /^add table$/i }));
      expect(
        await screen.findByText("Rows must be between 1 and 20")
      ).toBeInTheDocument();

      // Valid value + Enter key submits
      fireEvent.change(rowsInput2, { target: { value: "4" } });
      fireEvent.keyDown(rowsInput2, { key: "Enter", code: "Enter" });
      expect(
        screen.queryByRole("heading", { name: "Add table" })
      ).not.toBeInTheDocument();
      // The dialog closing is not enough: Enter must have INSERTED the table
      // into the editor, which a close-only submit would silently skip.
      await vi.waitFor(() => expect(nodeCount(TableNode)).toBe(1));
    });
  });

  describe("Video dialog", () => {
    it("opens, disables submit when empty, shows preview, and submits with Enter", async () => {
      const { openVideo, nodeCount } = renderPluginHarness();

      openVideo();
      expect(
        await screen.findByRole("heading", { name: "Embed Video" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /^embed video$/i })
      ).toBeDisabled();

      // Cancel closes
      fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
      expect(
        screen.queryByRole("heading", { name: "Embed Video" })
      ).not.toBeInTheDocument();

      // Re-open and fill YouTube URL
      openVideo();
      const urlInput = await screen.findByLabelText(/video url/i);
      fireEvent.change(urlInput, {
        target: { value: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
      });

      expect(await screen.findByText(/video detected/i)).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /^embed video$/i })
      ).toBeEnabled();

      // Enter key submits — and must INSERT the video node, not merely close
      fireEvent.keyDown(urlInput, { key: "Enter", code: "Enter" });
      expect(
        screen.queryByRole("heading", { name: "Embed Video" })
      ).not.toBeInTheDocument();
      await vi.waitFor(() => expect(nodeCount(VideoNode)).toBe(1));
    });
  });

  describe("Button Link dialog", () => {
    it("opens, validates URL on submit, and submits with Enter", async () => {
      const { openButtonLink, nodeCount } = renderPluginHarness();

      openButtonLink();
      expect(
        await screen.findByRole("heading", { name: "Add button link" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /^add button$/i })
      ).toBeDisabled();

      const textInput = screen.getByLabelText(/^button text/i);
      const urlInput = screen.getByLabelText(/^url/i);

      // Invalid URL error on submit
      fireEvent.change(textInput, { target: { value: "Documentation" } });
      fireEvent.change(urlInput, { target: { value: "javascript:alert(1)" } });
      expect(
        screen.getByRole("button", { name: /^add button$/i })
      ).toBeEnabled();

      fireEvent.click(screen.getByRole("button", { name: /^add button$/i }));
      expect(
        await screen.findByText("Please enter a valid URL")
      ).toBeInTheDocument();

      // Valid URL + Enter key submits — and must INSERT the button node
      fireEvent.change(urlInput, { target: { value: "https://nextlyhq.com" } });
      fireEvent.keyDown(urlInput, { key: "Enter", code: "Enter" });
      expect(
        screen.queryByRole("heading", { name: "Add button link" })
      ).not.toBeInTheDocument();
      await vi.waitFor(() => expect(nodeCount(ButtonLinkNode)).toBe(1));
    });

    it("names each colour's picker and its hex value field", async () => {
      const { openButtonLink } = renderPluginHarness();

      openButtonLink();
      await screen.findByRole("heading", { name: "Add button link" });

      // The picker takes the visible label; the typed value beside it has a
      // name of its own rather than its placeholder.
      for (const colour of ["Background Color", "Text Color"]) {
        expect(screen.getByLabelText(colour)).toHaveAttribute("type", "color");
        expect(
          screen.getByRole("textbox", { name: `${colour} hex value` })
        ).toBeInTheDocument();
      }
    });
  });

  describe("Button Group dialog", () => {
    it("gates confirm on filled buttons, validates URLs, and submits with Enter", async () => {
      const { openButtonGroup, nodeCount } = renderPluginHarness();

      openButtonGroup();
      expect(
        await screen.findByRole("heading", { name: "Add button group" })
      ).toBeInTheDocument();

      // Confirm is disabled while any button is missing text or a URL
      expect(
        screen.getByRole("button", { name: /^add button group$/i })
      ).toBeDisabled();

      // Non-empty but invalid URL leaves confirm enabled so the error
      // banner stays reachable, mirroring the button-link dialog
      const textInputs = await screen.findAllByPlaceholderText("Click here");
      const urlInputs = screen.getAllByPlaceholderText("https://example.com");
      fireEvent.change(textInputs[0], { target: { value: "Docs" } });
      fireEvent.change(urlInputs[0], {
        target: { value: "javascript:alert(1)" },
      });
      fireEvent.change(textInputs[1], { target: { value: "Blog" } });
      fireEvent.change(urlInputs[1], { target: { value: "/blog" } });
      expect(
        screen.getByRole("button", { name: /^add button group$/i })
      ).toBeEnabled();

      fireEvent.click(
        screen.getByRole("button", { name: /^add button group$/i })
      );
      expect(
        await screen.findByText("Button 1: Please enter a valid URL")
      ).toBeInTheDocument();

      // Cancel closes and resets
      fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
      expect(
        screen.queryByRole("heading", { name: "Add button group" })
      ).not.toBeInTheDocument();

      // Re-open, fill valid buttons, and submit with Enter from a text
      // input — the parity behavior the shared shell gives this dialog
      openButtonGroup();
      const textInputs2 = await screen.findAllByPlaceholderText("Click here");
      const urlInputs2 = screen.getAllByPlaceholderText("https://example.com");
      fireEvent.change(textInputs2[0], { target: { value: "Docs" } });
      fireEvent.change(urlInputs2[0], { target: { value: "/docs" } });
      fireEvent.change(textInputs2[1], { target: { value: "Blog" } });
      fireEvent.change(urlInputs2[1], { target: { value: "/blog" } });

      fireEvent.keyDown(urlInputs2[1], { key: "Enter", code: "Enter" });
      expect(
        screen.queryByRole("heading", { name: "Add button group" })
      ).not.toBeInTheDocument();
      // Enter must have INSERTED the button group node, not merely closed
      await vi.waitFor(() => expect(nodeCount(ButtonGroupNode)).toBe(1));
    });
  });
});
