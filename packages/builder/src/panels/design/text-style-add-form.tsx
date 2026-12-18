"use client";

/**
 * The form "+ Add text style" opens: a text style's own editor
 * (`text-style-editor.tsx`) over a draft, with Cancel, "Add text style" and
 * "Add another". It starts on the site's Body font with no name; nothing is
 * made until it is added, so its changes are held here and stored with it as
 * one edit.
 *
 * @module text-style-add-form
 */
import type { SiteTokenSet, TokenMode } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { DESIGN_ADD_WORDS as WORDS } from "../../glossary/editor-words";

import {
  AddForm,
  markedFields,
  saysWhy,
  type AddFormHost,
} from "./add-popover";
import { TextStyleEditor } from "./text-style-editor";
import type { TextStyleDevice, TextStyleTier } from "./text-style-parts";
import { NEW_TEXT_STYLE, type TextStyleDraft } from "./text-style-plans";
import { ValueBeingMade } from "./variable-value-controls";

/** A new style has no id yet, and nothing here asks for one. */
const NO_ID = "";

/**
 * The draft with new styles. A size no longer the one its two fluid sizes
 * made lets them go, so they are never stored beside a size they didn't make.
 */
function withStyles(
  was: TextStyleDraft,
  styles: TextStyleDraft["styles"]
): TextStyleDraft {
  const kept = Object.entries(was.fluidSizes ?? {}).filter(
    ([device]) =>
      styles.base?.[device]?.fontSize === was.styles.base?.[device]?.fontSize
  );
  return kept.length === 0
    ? { styles }
    : { styles, fluidSizes: Object.fromEntries(kept) };
}

export function TextStyleAddForm({
  tokens,
  mode,
  devices,
  tiers,
  host,
  onMake,
}: {
  tokens: SiteTokenSet | undefined;
  mode: TokenMode;
  devices: readonly TextStyleDevice[];
  tiers: readonly TextStyleTier[];
  host: AddFormHost;
  /** Makes the style: the refusal in words, or the id it was given. */
  onMake: (
    name: string,
    draft: TextStyleDraft
  ) => Promise<{ refused: string } | { id: string }>;
}): React.JSX.Element {
  const issueId = `${React.useId()}-issue`;
  const words = WORDS.forms["text style"];
  const [name, setName] = React.useState("");
  const [draft, setDraft] = React.useState<TextStyleDraft>(NEW_TEXT_STYLE);
  const [issue, setIssue] = React.useState<string | undefined>();
  const parts = React.useRef<HTMLDivElement>(null);
  // One add at a time: a second Enter while it is stored adds nothing.
  const busy = React.useRef(false);

  const make = async (another: boolean): Promise<void> => {
    // A part refused as the press left it says so a moment later, as its
    // editor answers every write; with one refused, nothing is added.
    await new Promise(resolve => window.setTimeout(resolve, 0));
    if (parts.current === null) return;
    if (markedFields(parts.current) !== undefined) {
      if (!saysWhy(parts.current)) setIssue(WORDS.markedValue);
      return;
    }
    const answer = await onMake(name, draft);
    if ("refused" in answer) {
      setIssue(answer.refused);
      return;
    }
    host.added(
      WORDS.added(name.trim()),
      page =>
        page.querySelector<HTMLElement>(
          `[data-text-style="${CSS.escape(answer.id)}"]`
        ),
      another
    );
  };
  const add = (another: boolean): void => {
    if (busy.current) return;
    busy.current = true;
    void make(another).finally(() => {
      busy.current = false;
    });
  };

  return (
    <AddForm
      title={words.title}
      add={words.add}
      host={host}
      issue={{ id: issueId, text: issue }}
      onAdd={add}
    >
      <div ref={parts} onInput={() => setIssue(undefined)}>
        <ValueBeingMade.Provider value={issueId}>
          <TextStyleEditor
            id={NO_ID}
            making
            name={name}
            namePlaceholder={WORDS.example(words.example)}
            styles={draft.styles}
            tokens={tokens}
            mode={mode}
            devices={devices}
            tiers={tiers}
            heldBy={undefined}
            onRename={next => {
              setName(next);
              return Promise.resolve(undefined);
            }}
            write={change => {
              const answer = change(draft.styles);
              if (answer.kind === "refused") {
                return Promise.resolve(answer.reason);
              }
              if (answer.kind === "write") {
                // Judged on what the form shows, and made over the latest, so
                // two changes made at once are both kept.
                setDraft(was => {
                  const next = change(was.styles);
                  return next.kind === "write"
                    ? withStyles(was, next.styles)
                    : was;
                });
              }
              return Promise.resolve(undefined);
            }}
            fluidSizes={draft.fluidSizes}
            onFluid={(device, sizes, value) => {
              setDraft(was => ({
                styles: {
                  ...was.styles,
                  base: {
                    ...was.styles.base,
                    [device]: { ...was.styles.base?.[device], fontSize: value },
                  },
                },
                fluidSizes: {
                  ...was.fluidSizes,
                  [device]: { small: sizes.small, large: sizes.large },
                },
              }));
              return Promise.resolve(undefined);
            }}
          />
        </ValueBeingMade.Provider>
      </div>
    </AddForm>
  );
}
