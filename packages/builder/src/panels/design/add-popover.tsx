"use client";

/**
 * "+ Add …" and the form it opens beside the panel, for everything the Design
 * panel adds: a colour, a value of any kind, a group of colours, a text style.
 * Pressing it makes nothing. The form asks for what the new thing is, and only
 * its own "Add …" makes it; Cancel, Escape or a click outside leave the list
 * as it was, so no "New radius" is left behind by an author who changed their
 * mind.
 *
 * "Add" closes the form and puts focus on the new row, or, where a search
 * hides it, back on the button pressed. "Add another" adds too, then empties
 * the form and starts over on its first field. A line read out says what was
 * added either way.
 *
 * Keyboard: Enter in any of the form's fields adds, once the field has handed
 * over what it holds; a list or a picker the form opens keeps its own Enter.
 *
 * @module add-popover
 */
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
} from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";
import { flushSync } from "react-dom";

import { isInput, isTextArea } from "../../canvas/dom-kind";
import { DESIGN_ADD_WORDS as WORDS } from "../../glossary/editor-words";
import { composingKey } from "../../inspector/commit-on-enter";

import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";
import {
  CloseVariableEditor,
  VariablePreview,
} from "./variable-value-controls";

/** Finds what was just added once it is drawn, for focus to go to. */
export type FindAdded = (page: Document) => HTMLElement | null | undefined;

/**
 * Whether a form's fields can be added as they stand on screen: none marked
 * as refused, which would keep the value from before it, and none emptied.
 * `refused` is a field with a reason to correct; `empty`, one marked for
 * holding nothing.
 */
export function markedFields(
  fields: HTMLElement | null
): "refused" | "empty" | undefined {
  if (fields === null) return undefined;
  const marked = [...fields.querySelectorAll('[aria-invalid="true"]')];
  if (
    marked.some(
      field =>
        (isInput(field) || isTextArea(field)) && field.value.trim() === ""
    )
  ) {
    return "empty";
  }
  return marked.length > 0 || saysWhy(fields) ? "refused" : undefined;
}

/** Whether the fields say themselves why one of them was refused. */
export function saysWhy(fields: HTMLElement | null): boolean {
  return fields !== null && fields.querySelector('[role="alert"]') !== null;
}

/** A variable's row, by what the panel keys it under. */
export function rowOf(key: string): FindAdded {
  return page =>
    page.querySelector<HTMLElement>(`[data-variable-key="${CSS.escape(key)}"]`);
}

/** What a form tells the popover it is drawn in. */
export interface AddFormHost {
  /** Closes the form; nothing is made. */
  readonly cancel: () => void;
  /**
   * The new thing is made: says so, then closes the form with focus on it,
   * or, for "Add another", empties the form for the next one.
   */
  readonly added: (said: string, find: FindAdded, another: boolean) => void;
  /** The button that opened the form. */
  readonly from: () => HTMLElement | null;
  /** The form starts over, emptied by "Add another". */
  readonly again: boolean;
}

/** How long a new row may take to be drawn after its form has closed. */
const ROW_DRAWN_MS = 2_000;

/**
 * Moves focus from the button to a new row drawn only once the panel has read
 * the site's values again. Stops as soon as the author has gone elsewhere.
 */
function focusOnceDrawn(find: FindAdded, from: HTMLElement): void {
  const page = from.ownerDocument;
  const until = performance.now() + ROW_DRAWN_MS;
  const look = (): void => {
    if (page.activeElement !== from) return;
    const row = find(page);
    if (row !== null && row !== undefined) {
      if (!row.hasAttribute("data-open")) row.focus();
      return;
    }
    if (performance.now() < until) window.requestAnimationFrame(look);
  };
  window.requestAnimationFrame(look);
}

/**
 * The button and its form. `kinds` is what it adds: one kind opens its form
 * at once, several are offered in a short menu first.
 */
export function AddPopover<Kind extends string>({
  words,
  named,
  kinds,
  formName,
  lineClass = "nx-colour-add__row",
  buttonClass = "nx-vars__add-row",
  onOpen,
  onSettled,
  children,
}: {
  /** The words drawn on the button. */
  words: string;
  /** Its accessible name, where the words alone don't tell it apart. */
  named?: string | undefined;
  readonly kinds: readonly (readonly [Kind, string])[];
  /** The form's accessible name, for a kind. */
  formName: (kind: Kind) => string;
  lineClass?: string;
  buttonClass?: string;
  onOpen?: (() => void) | undefined;
  /** The form has closed, and focus is where it is going. */
  onSettled?: (() => void) | undefined;
  /** The form for a kind; made anew for each "Add another". */
  children: (kind: Kind, host: AddFormHost) => React.ReactNode;
}): React.JSX.Element {
  const [open, setOpen] = React.useState<Kind | null>(null);
  const [round, setRound] = React.useState(0);
  // Said beside the button once the form has closed, and in the form while it
  // stays open: the form is modal, so nothing outside it is read out then.
  const [said, setSaid] = React.useState("");
  const [saidInside, setSaidInside] = React.useState("");
  const line = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  // Where focus goes as the form closes: the last thing added, nowhere where
  // a control in the form sent the author elsewhere, else the button.
  const landing = React.useRef<FindAdded | "elsewhere" | null>(null);

  const start = (kind: Kind): void => {
    landing.current = null;
    setSaid("");
    setSaidInside("");
    setRound(0);
    setOpen(kind);
    onOpen?.();
  };
  const host: AddFormHost = {
    cancel: () => setOpen(null),
    added: (text, find, another) => {
      landing.current = find;
      if (another) {
        setSaidInside(text);
        setRound(count => count + 1);
        return;
      }
      setSaid(text);
      setOpen(null);
    },
    from: () => button.current,
    again: round > 0,
  };
  const closed = (event: Event): void => {
    event.preventDefault();
    const to = landing.current;
    if (to === "elsewhere") {
      onSettled?.();
      return;
    }
    const from = button.current;
    // The button opened the form but isn't the popover's own trigger, so
    // nothing else would put focus back on it.
    if (to === null || from === null) {
      from?.focus();
      onSettled?.();
      return;
    }
    // Once the panel has drawn the new row in its opened list. Where the
    // panel opened the row's own editor, the editor has the focus and keeps
    // it.
    window.setTimeout(() => {
      const row = to(from.ownerDocument);
      if (row?.hasAttribute("data-open") !== true) (row ?? from).focus();
      onSettled?.();
      if (row === null || row === undefined) focusOnceDrawn(to, from);
    }, 0);
  };
  return (
    <Popover
      open={open !== null}
      onOpenChange={next => {
        if (!next) setOpen(null);
      }}
      modal
    >
      <BesidePanelAnchor row={line} />
      <div className={lineClass} ref={line}>
        <AddButton
          button={button}
          words={words}
          named={named}
          className={buttonClass}
          kinds={kinds}
          open={open !== null}
          onPick={start}
        />
        <span className="nx-sr-only" role="status">
          {said}
        </span>
      </div>
      <BesidePanelContent
        className="nx-vars-editor"
        aria-label={open === null ? undefined : formName(open)}
        onCloseAutoFocus={closed}
      >
        {open === null ? null : (
          // Nothing the form holds is the site's yet, so the canvas draws
          // none of it.
          <VariablePreview.Provider value={undefined}>
            <CloseVariableEditor.Provider
              value={() => {
                landing.current = "elsewhere";
                setOpen(null);
              }}
            >
              <React.Fragment key={round}>
                {children(open, host)}
              </React.Fragment>
              {/* Outside the part each round makes anew, so it is read out as
                  it changes; not a status, which says why a form can't add. */}
              <p className="nx-colour-add__said" aria-live="polite">
                {saidInside}
              </p>
            </CloseVariableEditor.Provider>
          </VariablePreview.Provider>
        )}
      </BesidePanelContent>
    </Popover>
  );
}

/** "+ Add spacing": a button for one kind, a menu for several. */
function AddButton<Kind extends string>({
  button,
  words,
  named,
  className,
  kinds,
  open,
  onPick,
}: {
  button: React.RefObject<HTMLButtonElement | null>;
  words: string;
  named: string | undefined;
  className: string;
  kinds: readonly (readonly [Kind, string])[];
  open: boolean;
  onPick: (kind: Kind) => void;
}): React.JSX.Element {
  // A kind was picked, so its form takes the focus the menu would hand back.
  const picked = React.useRef(false);
  const face = (
    <>
      <Plus aria-hidden="true" size={14} />
      {words}
    </>
  );
  const [only] = kinds;
  if (kinds.length === 1 && only !== undefined) {
    return (
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={named}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => onPick(only[0])}
      >
        {face}
      </button>
    );
  }
  return (
    // Not modal: a modal menu marks the panel around it aria-hidden while
    // its rows stay focusable (axe: aria-hidden-focus).
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          ref={button}
          type="button"
          className={className}
          aria-label={named}
        >
          {face}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="nx-vars__menu"
        onCloseAutoFocus={event => {
          if (!picked.current) return;
          picked.current = false;
          event.preventDefault();
        }}
      >
        {kinds.map(([kind, label]) => (
          <DropdownMenuItem
            key={kind}
            onSelect={() => {
              picked.current = true;
              onPick(kind);
            }}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A form's frame: its title, its fields, why it can't add, then Cancel and
 * "Add …", with "Add another" under them. The same for everything added.
 */
export function AddForm({
  title,
  add: addWords,
  host,
  issue,
  onAdd,
  children,
}: {
  title: string;
  /** The words on the button that makes it: "Add radius". */
  add: string;
  host: AddFormHost;
  /** Why it can't be added, said under the fields, and the line's id. */
  issue: { readonly id: string; readonly text: string | undefined };
  /** Makes it, or says why not; called with what the fields hold by then. */
  onAdd: (another: boolean) => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const form = React.useRef<HTMLDivElement>(null);
  // The latest, so a press reads what the field it committed has just set.
  const latest = React.useRef(onAdd);
  latest.current = onAdd;
  const { again } = host;
  // Emptied by "Add another", the form starts over on its first field; as it
  // opens, the popover puts focus there itself.
  React.useEffect(() => {
    if (!again) return;
    form.current?.querySelector<HTMLElement>("input, button")?.focus();
  }, [again]);
  const press = (another: boolean): void => {
    // A field still being typed in hands over its text as it is left.
    flushSync(() => {
      const active = form.current?.ownerDocument.activeElement;
      if (
        (isInput(active) || isTextArea(active)) &&
        form.current?.contains(active) === true
      ) {
        active.blur();
      }
    });
    latest.current(another);
  };
  return (
    <div
      ref={form}
      className="nx-vars-editor__body nx-colour-add"
      // Names and values are code-like words, which a spell-checker
      // underlines as misspelt.
      spellCheck={false}
      onKeyDown={event => {
        if (event.key !== "Enter" || composingKey(event.nativeEvent)) return;
        // Not a button's Enter, nor one in a list the form opened, whose
        // keys reach here through the portal.
        const field = event.target;
        if (!isInput(field) && !isTextArea(field)) return;
        if (form.current?.contains(field) !== true) return;
        // In a longer text, Shift+Enter is a new line.
        if (isTextArea(field) && event.shiftKey) return;
        event.preventDefault();
        // The field has committed its own Enter by now: drawn, then added.
        flushSync(() => undefined);
        latest.current(false);
      }}
    >
      <div className="nx-colour-add__title">{title}</div>
      {children}
      {issue.text === undefined ? null : (
        <p className="nx-vars-editor__issue" id={issue.id} role="status">
          {issue.text}
        </p>
      )}
      <div className="nx-colour-add__actions">
        <Button type="button" variant="outline" size="sm" onClick={host.cancel}>
          {WORDS.cancel}
        </Button>
        <Button type="button" size="sm" onClick={() => press(false)}>
          {addWords}
        </Button>
        <button
          type="button"
          className="nx-vars__link nx-colour-add__another"
          onClick={() => press(true)}
        >
          {WORDS.another}
        </button>
      </div>
    </div>
  );
}
