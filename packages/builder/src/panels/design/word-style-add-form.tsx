"use client";

/**
 * The form "+ Add word style" opens: a word style's own editor
 * (`word-style-editor.tsx`) over a draft, with Cancel, "Add word style" and
 * "Add another", as every "+ Add" in Design asks first. It starts a bit
 * bigger than the text around it, with no name; nothing is made until it is
 * added.
 *
 * @module word-style-add-form
 */
import type { SiteTokenSet, TokenMode } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { DESIGN_ADD_WORDS } from "../../glossary/editor-words";
import { WORD_STYLE_DESIGN_WORDS as WORDS } from "../../glossary/word-style-words";

import { AddForm, type AddFormHost } from "./add-popover";
import { WordStyleEditor } from "./word-style-editor";
import { NEW_WORD_STYLE, type WordStyleDraft } from "./word-style-plans";

/** A made style's row, for focus to go to once it is drawn. */
export function wordStyleRow(
  id: string
): (page: Document) => HTMLElement | null {
  return page =>
    page.querySelector<HTMLElement>(`[data-word-style="${CSS.escape(id)}"]`);
}

export function WordStyleAddForm({
  tokens,
  mode,
  host,
  onMake,
}: {
  tokens: SiteTokenSet | undefined;
  mode: TokenMode;
  host: AddFormHost;
  /** Makes the style: why not in words, or the id it was given. */
  onMake: (draft: WordStyleDraft) => { refused: string } | { id: string };
}): React.JSX.Element {
  const issueId = `${React.useId()}-issue`;
  const [draft, setDraft] = React.useState<WordStyleDraft>(NEW_WORD_STYLE);
  const [issue, setIssue] = React.useState<string | undefined>();
  // The latest draft, so a press reads what the field it committed just set.
  const latest = React.useRef(draft);
  latest.current = draft;

  const add = (another: boolean): void => {
    const answer = onMake(latest.current);
    if ("refused" in answer) {
      setIssue(answer.refused);
      return;
    }
    host.added(
      DESIGN_ADD_WORDS.added(latest.current.name.trim()),
      wordStyleRow(answer.id),
      another
    );
  };

  return (
    <AddForm
      title={WORDS.add.title}
      add={WORDS.add.add}
      host={host}
      issue={{ id: issueId, text: issue }}
      onAdd={add}
    >
      <WordStyleEditor
        style={draft}
        tokens={tokens}
        mode={mode}
        readOnly={false}
        namePlaceholder={DESIGN_ADD_WORDS.example(WORDS.add.example)}
        onChange={next => {
          setIssue(undefined);
          latest.current = next;
          setDraft(next);
        }}
      />
    </AddForm>
  );
}
