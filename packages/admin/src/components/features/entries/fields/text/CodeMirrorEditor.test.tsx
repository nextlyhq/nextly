/**
 * The code editor doesn't wait for its language. Its text is there to read and
 * to type in from the first moment, the colours come when the language's file
 * has, and what was typed meanwhile is kept, with the caret where it was. A
 * file that can't be fetched costs the colours alone.
 *
 * @module components/entries/fields/text/CodeMirrorEditor.test
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import type { EditorView } from "@uiw/react-codemirror";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as codeLanguage from "@admin/lib/code-language";

import { CodeMirrorEditor } from "./CodeMirrorEditor";

const actual = codeLanguage.codeLanguageSupport;

/** Holds a language's file back until the test lets it come, or fail. */
function holdTheLanguage() {
  let settle: { come: () => void; fail: () => void } | undefined;
  vi.spyOn(codeLanguage, "codeLanguageSupport").mockImplementation(
    language =>
      new Promise((resolve, reject) => {
        settle = {
          come: () => void actual(language).then(resolve, reject),
          fail: () => reject(new Error("the file could not be fetched")),
        };
      })
  );
  return {
    come: () => act(async () => settle?.come()),
    fail: () => act(async () => settle?.fail()),
  };
}

let view: EditorView | undefined;

function Editor({
  text,
  language = "json",
}: {
  text: string;
  language?: "json" | "plaintext";
}) {
  const [value, setValue] = useState(text);
  return (
    <CodeMirrorEditor
      value={value}
      onChange={setValue}
      language={language}
      disabled={false}
      readOnly={false}
      minHeight={200}
      editorOptions={{}}
      label="Settings"
      onCreateEditor={created => {
        view = created;
      }}
    />
  );
}

/**
 * The pieces of the editor's text its language colours. The editor's own marks
 * (a bracket beside the caret, a finding) are named `cm-`, and need none.
 */
const coloured = () =>
  [...document.querySelectorAll(".cm-line span[class]")]
    .filter(span => !span.className.startsWith("cm-"))
    .map(span => span.textContent);

/** Types at the end, as a person does. */
const typeAtTheEnd = (text: string) =>
  act(async () => {
    const at = view!.state.doc.length;
    view!.dispatch({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      userEvent: "input.type",
    });
  });

describe("the code editor while its language loads", () => {
  beforeEach(() => {
    view = undefined;
    vi.restoreAllMocks();
  });

  it("shows its text, takes typing, and colours both once the language is here", async () => {
    const language = holdTheLanguage();
    render(<Editor text={'{ "a": true'} />);

    const editor = await screen.findByRole("textbox", { name: "Settings" });
    expect(editor).toHaveTextContent('{ "a": true');
    expect(coloured()).toEqual([]);

    await typeAtTheEnd(' , "b": 2 }');
    expect(editor).toHaveTextContent('{ "a": true , "b": 2 }');

    await language.come();
    await waitFor(() => expect(coloured()).toContain('"b"'));
    expect(coloured()).toEqual(expect.arrayContaining(['"a"', "true", "2"]));
    expect(view!.state.doc.toString()).toBe('{ "a": true , "b": 2 }');
    expect(view!.state.selection.main.head).toBe(view!.state.doc.length);
  });

  it("stays an editor without colours where the language can't be fetched", async () => {
    const language = holdTheLanguage();
    render(<Editor text='{ "a": 1 }' />);
    const editor = await screen.findByRole("textbox", { name: "Settings" });

    await language.fail();
    await typeAtTheEnd(" ");

    expect(editor).toHaveTextContent('{ "a": 1 }');
    expect(coloured()).toEqual([]);
  });
});
