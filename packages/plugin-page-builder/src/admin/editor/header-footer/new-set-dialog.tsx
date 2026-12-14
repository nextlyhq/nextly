"use client";

/**
 * "+ New header & footer" in the Pages panel: a dialog asking for the new
 * set's name and what it starts from (a copy of the site default, the
 * starter header and footer, or empty), then opening the new set in the
 * builder, with a way back to where it was asked from.
 *
 * The set is made as a draft through the plugin's route, as the caller, so
 * the sets collection's own create rules decide; a refusal is said in the
 * dialog, which stays open with what was typed.
 *
 * @module admin/editor/header-footer/new-set-dialog
 */
import { headerAndFooterNamed } from "@nextlyhq/builder";
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
} from "@nextlyhq/ui";
import { useId, useState, type FormEvent, type JSX } from "react";

import {
  LAYOUT_NEW_ROUTE_PATH,
  LAYOUT_TITLE_MAX,
  type NewLayoutBody,
  type NewLayoutStart,
  type WrittenLayout,
} from "../../../layout-writes-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import { openDocument } from "../components/edit-component";

import { setBuilderAddress } from "./set-address";

/** What the dialog needs to know of the site's sets. */
export interface NewSetFacts {
  /** The sets collection, as the site resolved it. */
  readonly collection: string;
  /** The site default's title, or null where there is none to copy. */
  readonly defaultTitle: string | null;
  /** What the document open here is called, which the new set's Back says. */
  readonly here: string | undefined;
}

/** Each start, as the dialog words it: the default is never named by its title. */
function startLabel(start: NewLayoutStart): string {
  if (start === "copy-default") return "A copy of the site default";
  if (start === "starter") return "The starter header and footer";
  return "Empty";
}

/** What each start makes, said under it. */
const START_NOTES: Readonly<Record<NewLayoutStart, string>> = {
  "copy-default": "The same header and footer, to change from there.",
  starter: "A new plain header and footer of its own, to edit.",
  empty: "No header or footer yet.",
};

/** What a refused write says: core's own words, or a plain fallback. */
function refusalOf(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "The header & footer could not be made. Try again.";
}

/** Make the set, answering it as written. */
async function makeSet(body: NewLayoutBody): Promise<WrittenLayout> {
  const answer = await writePluginRoute<{ item?: WrittenLayout }>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: LAYOUT_NEW_ROUTE_PATH,
    method: "POST",
    body,
  });
  if (answer?.item === undefined) {
    throw new Error(
      "The header & footer could not be made: the answer held no header & footer."
    );
  }
  return answer.item;
}

export function NewSetDialog({
  open,
  onOpenChange,
  facts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  facts: NewSetFacts;
}): JSX.Element {
  // Not closed while the set is being made: its opening would come after
  // the author had dismissed the dialog and gone back to work.
  const [making, setMaking] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next && making) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        // The builder's tokens: the form's notes and refusal read them.
        className="nx-builder-tokens nx-pb-new-set"
        data-slot="new-set-dialog"
      >
        <DialogTitle>New header & footer</DialogTitle>
        <DialogDescription>
          A header and a footer that pages can use.
        </DialogDescription>
        {/* Mounted only while open, so each opening starts afresh. */}
        {open ? (
          <NewSetForm
            facts={facts}
            onCancel={() => onOpenChange(false)}
            onMaking={setMaking}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's form: the name, the start, and Create. */
function NewSetForm({
  facts,
  onCancel,
  onMaking,
}: {
  facts: NewSetFacts;
  onCancel: () => void;
  /** Says whether the set is being made, which the dialog can't be closed during. */
  onMaking: (making: boolean) => void;
}): JSX.Element {
  const nameId = useId();
  const startId = useId();
  const starts: NewLayoutStart[] =
    facts.defaultTitle === null
      ? ["starter", "empty"]
      : ["copy-default", "starter", "empty"];
  const [title, setTitle] = useState("");
  const [start, setStart] = useState<NewLayoutStart>(starts[0] ?? "empty");
  const [busy, setBusyState] = useState(false);
  const setBusy = (next: boolean) => {
    setBusyState(next);
    onMaking(next);
  };
  const [problem, setProblem] = useState<string | null>(null);
  // The set once made, with where it opens. Opening it may not happen: the
  // admin asks about unsaved work here first, and "Stay" keeps this page. So
  // it is kept, and the dialog opens it again rather than making another.
  const [made, setMade] = useState<{
    readonly title: string;
    readonly address: string;
  } | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (made !== null) {
      openDocument(made.address);
      return;
    }
    const named = title.trim();
    if (named === "") {
      setProblem("Give the header & footer a name.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const set = await makeSet({ title: named, start });
      const address = setBuilderAddress(
        facts.collection,
        set.id,
        window.location,
        facts.here
      );
      setMade({ title: named, address });
      setBusy(false);
      // Another document, loaded afresh: the admin asks first about unsaved
      // work here, as for any page opened from the builder.
      openDocument(address);
    } catch (error) {
      setProblem(refusalOf(error));
      setBusy(false);
    }
  };
  return (
    <form
      className="nx-pb-new-set__form"
      onSubmit={event => void submit(event)}
    >
      <div className="nx-pb-setting__field">
        <Label htmlFor={nameId}>Name</Label>
        <Input
          id={nameId}
          value={title}
          maxLength={LAYOUT_TITLE_MAX}
          onChange={event => setTitle(event.target.value)}
          aria-invalid={problem !== null ? true : undefined}
          autoFocus
        />
      </div>
      <fieldset className="nx-pb-new-set__starts">
        <legend
          id={startId}
          className="nx-pb-setting__label nx-pb-new-set__legend"
        >
          Start from
        </legend>
        <RadioGroup
          aria-labelledby={startId}
          value={start}
          onValueChange={value => setStart(value as NewLayoutStart)}
          className="nx-pb-new-set__starts"
        >
          {starts.map(each => (
            <StartChoice key={each} start={each} label={startLabel(each)} />
          ))}
        </RadioGroup>
      </fieldset>
      {problem === null ? null : (
        <p role="alert" className="nx-pb-setting__refusal">
          {problem}
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={busy}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {made === null
            ? "Create"
            : `Open ${headerAndFooterNamed(made.title)}`}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** One start: its radio, its words and what it makes. */
function StartChoice({
  start,
  label,
}: {
  start: NewLayoutStart;
  label: string;
}): JSX.Element {
  const id = useId();
  return (
    <div className="nx-pb-new-set__start">
      <RadioGroupItem id={id} value={start} className="nx-pb-new-set__radio" />
      <Label htmlFor={id} className="nx-pb-new-set__start-label">
        <span className="nx-pb-new-set__start-name">{label}</span>
        <span className="nx-pb-setting__hint">{START_NOTES[start]}</span>
      </Label>
    </div>
  );
}
