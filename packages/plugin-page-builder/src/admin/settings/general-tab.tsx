"use client";

/**
 * Settings' General tab: the site's homepage, its default header and its
 * default footer, and whether words may have a colour that is not the site's,
 * each a choice of the tab's, saved together with its one Save.
 *
 * A choice is a draft until saved, so a wrong pick changes nothing on the live
 * site; "Discard changes" puts the saved values back. The header and the
 * footer are saved in one write, then the homepage through the same route
 * "Set as homepage…" uses, so the two never disagree. A site that draws its
 * header and footer in code shows neither picker.
 *
 * @module admin/settings/general-tab
 */
import type { PagePart } from "@nextlyhq/blocks-engine";
import {
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  toast,
} from "@nextlyhq/ui";
import { useEffect, useId, useState, type JSX } from "react";

import {
  sameSitePartChoice,
  type SitePartChoice,
  type SitePartOption,
  type SitePartsRead,
  type SitePartsRequest,
  type SiteWordColours,
} from "../../library-contract";
import { HomepageSetting } from "../editor/site-settings/settings-homepage";
import {
  HEADER_FOOTER_IN_CODE_LINE,
  useHeaderFooterInCode,
} from "../header-footer-in-code";
import { useHomePage, useSetHomePage } from "../home-page-client";
import { useAskChoicesAgain } from "../page-layout";

import {
  GENERAL_DISCARD,
  GENERAL_SAVE,
  GENERAL_SAVED,
  SITE_PART_NONE,
  SITE_PART_WORDS,
  SITE_PARTS_FAILED,
  WORD_COLOURS_WORDS,
} from "./settings-words";
import {
  choiceOf,
  choiceValue,
  saveSiteParts,
  useSiteParts,
  type SitePartsQuery,
} from "./site-parts-client";
import {
  saveCustomWordColours,
  useSavedWordColours,
} from "./word-colours-client";

/** What General holds unsaved: each value changed, or undefined. */
interface Draft {
  readonly homepage?: string;
  readonly header?: SitePartChoice;
  readonly footer?: SitePartChoice;
  readonly customWordColours?: boolean;
}

export interface GeneralTabProps {
  /** Told whether General holds unsaved changes, so leaving can ask first. */
  readonly onEditingChange?: (editing: boolean) => void;
  /** Told while a save is in flight, so nothing closes under it. */
  readonly onSavingChange?: (saving: boolean) => void;
}

/** The message a refused save carries, else a plain one. */
function messageOf(reason: unknown): string {
  return reason instanceof Error && reason.message !== ""
    ? reason.message
    : "Couldn't save the settings.";
}

/** Whether a value was chosen, and is not the one saved. */
function isChange<T>(chosen: T | undefined, saved: T | undefined): boolean {
  return chosen !== undefined && chosen !== saved;
}

/** What of `draft` differs from what is saved: what Save would write. */
function changesOf(
  draft: Draft,
  savedHome: string | undefined,
  saved: SitePartsRead | undefined,
  savedWordColours: boolean | undefined
): Draft {
  const changes: { -readonly [K in keyof Draft]: Draft[K] } = {};
  if (isChange(draft.homepage, savedHome)) {
    changes.homepage = draft.homepage;
  }
  for (const part of PARTS) {
    const chosen = draft[part];
    if (
      chosen !== undefined &&
      !sameSitePartChoice(chosen, saved?.[part] ?? null)
    ) {
      changes[part] = chosen;
    }
  }
  if (isChange(draft.customWordColours, savedWordColours)) {
    changes.customWordColours = draft.customWordColours;
  }
  return changes;
}

/** The parts, in the order General shows them. */
const PARTS = ["header", "footer"] as const;

/**
 * General's one Save: the header and footer in one write, then the switch for
 * words' colours, then the homepage. Answers the draft left to try again
 * (empty once all is saved, the homepage alone where only it was refused) and,
 * where the header or footer was saved, the site's answer with them.
 */
async function saveChanges(
  changes: Draft,
  setHomePage: (id: string) => Promise<unknown>,
  /** The settings' version the pickers were read at. */
  version: string | undefined,
  /** Tells the page's own header and footer reads the site's have changed. */
  partsChanged: () => void,
  /** Told what the switch for words' colours is saved as. */
  wordColoursSaved: (saved: SiteWordColours) => void
): Promise<{ left: Draft; saved?: SitePartsRead }> {
  const request: SitePartsRequest = {
    ...(changes.header === undefined ? {} : { header: changes.header }),
    ...(changes.footer === undefined ? {} : { footer: changes.footer }),
  };
  let saved: SitePartsRead | undefined;
  if (Object.keys(request).length > 0) {
    // With the version read, so a change saved since refuses this one.
    saved = await saveSiteParts(
      version === undefined ? request : { ...request, version }
    );
    // A canvas behind the builder's dialog draws the new header and footer.
    partsChanged();
  }
  if (changes.customWordColours !== undefined) {
    wordColoursSaved(await saveCustomWordColours(changes.customWordColours));
  }
  const withSaved = saved === undefined ? {} : { saved };
  if (changes.homepage === undefined) return { left: {}, ...withSaved };
  // Undefined is a refusal, which the hook has already reported.
  const chosen = await setHomePage(changes.homepage);
  return {
    left: chosen === undefined ? { homepage: changes.homepage } : {},
    ...withSaved,
  };
}

/**
 * What General compares its draft with and shows: the save's own answer
 * until the read it was given over has been read again, then the read.
 *
 * Read again means a new answer, or, where `fetching` is given, a read that
 * began after the save and has finished: a read that comes back equal to the
 * one before can keep the very same object, and what it holds is still what
 * is stored now, which someone else may have changed since the save. A read
 * that `failed` says nothing of what is stored and keeps the answer from
 * before the save, so the save's own stays until a read succeeds.
 */
function useSaved<T>(read: T | undefined, fetching = false, failed = false) {
  const [answer, setAnswer] = useState<{
    saved: T;
    over: T | undefined;
    /** No read was in flight since the save: the next one is a new one. */
    idle: boolean;
    /** A read began after the save. */
    asked: boolean;
  } | null>(null);
  // Set while drawing, React's way of keeping state that follows a prop: it
  // draws again at once, before anything is shown.
  if (answer !== null && !answer.idle && !fetching) {
    setAnswer({ ...answer, idle: true });
  } else if (answer !== null && answer.idle && !answer.asked && fetching) {
    setAnswer({ ...answer, asked: true });
  }
  const readAgain = answer !== null && answer.asked && !fetching && !failed;
  if (readAgain) setAnswer(null);
  const current =
    answer !== null && !readAgain && answer.over === read ? answer.saved : read;
  return {
    current,
    answered: (saved: T): void =>
      setAnswer({ saved, over: read, idle: !fetching, asked: false }),
  };
}

export function GeneralTab({
  onEditingChange,
  onSavingChange,
}: GeneralTabProps): JSX.Element {
  const inCode = useHeaderFooterInCode();
  const parts = useSiteParts(!inCode);
  const home = useHomePage();
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const setHomePage = useSetHomePage(error =>
    toast.error(error.message || "Couldn't set the homepage.")
  );
  const askChoicesAgain = useAskChoicesAgain();
  const savedParts = useSaved(parts.data);
  const wordColours = useWordColoursChoice();
  // A draft equal to what is saved is no change, so Save stays quiet.
  const changes = changesOf(
    draft,
    home.state === "ready" ? home.page?.id : undefined,
    savedParts.current,
    wordColours.saved
  );
  const editing = Object.keys(changes).length > 0;
  useEffect(() => onEditingChange?.(editing), [editing, onEditingChange]);
  useEffect(() => onSavingChange?.(saving), [saving, onSavingChange]);

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const { left, saved } = await saveChanges(
        changes,
        setHomePage,
        savedParts.current?.version,
        askChoicesAgain,
        wordColours.answered
      );
      if (saved !== undefined) savedParts.answered(saved);
      setDraft(left);
      if (Object.keys(left).length === 0) toast.success(GENERAL_SAVED);
    } catch (reason) {
      toast.error(messageOf(reason));
    } finally {
      // Read again whatever the answer: after a save, to show it; after a
      // refusal (a change saved meanwhile), so the draft kept is compared
      // with, and saved from, what is saved now.
      parts.refetch();
      wordColours.readAfter(changes);
      setSaving(false);
    }
  };

  return (
    <div className="nx-pb-settings-general">
      <HomepageSetting
        draft={{
          value: draft.homepage,
          onChange: id => setDraft(held => ({ ...held, homepage: id })),
          disabled: saving,
        }}
      />
      <SitePartPickers
        inCode={inCode}
        parts={parts}
        read={savedParts.current}
        draft={draft}
        disabled={saving}
        onChange={(part, choice) =>
          setDraft(held => ({ ...held, [part]: choice }))
        }
      />
      <WordColoursSwitch
        saved={wordColours.saved}
        chosen={draft.customWordColours}
        disabled={saving}
        onChange={on => setDraft(held => ({ ...held, customWordColours: on }))}
      />
      <div className="nx-pb-settings-general__actions">
        <Button
          type="button"
          size="sm"
          disabled={!editing || saving}
          onClick={() => void save()}
        >
          {GENERAL_SAVE}
        </Button>
        {editing ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => setDraft({})}
          >
            {GENERAL_DISCARD}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What General compares its choice for words' colours with: what is saved, the
 * save's own answer first. Read again after a save that changed it, refused
 * or not.
 */
function useWordColoursChoice() {
  const read = useSavedWordColours();
  const { current, answered } = useSaved(
    read.data,
    read.fetching,
    read.error !== null
  );
  return {
    saved: current?.customWordColours,
    answered,
    readAfter: (changes: Draft): void => {
      if (changes.customWordColours !== undefined) read.refetch();
    },
  };
}

/**
 * Whether words may have a colour that is not the site's: off until chosen.
 * Unknown, and so not drawn, until what is saved is read.
 */
function WordColoursSwitch({
  saved,
  chosen,
  disabled,
  onChange,
}: {
  saved: boolean | undefined;
  /** The choice not saved yet, where there is one. */
  chosen: boolean | undefined;
  disabled: boolean;
  onChange: (on: boolean) => void;
}): JSX.Element | null {
  const id = useId();
  if (saved === undefined) return null;
  return (
    <section aria-labelledby={`${id}-label`} className="nx-pb-site-homepage">
      <div className="nx-pb-settings-general__actions">
        <Switch
          id={id}
          aria-describedby={`${id}-help`}
          checked={chosen ?? saved}
          disabled={disabled}
          onCheckedChange={onChange}
        />
        <Label
          id={`${id}-label`}
          htmlFor={id}
          className="nx-pb-site-homepage__label"
        >
          {WORD_COLOURS_WORDS.label}
        </Label>
      </div>
      <p id={`${id}-help`} className="nx-pb-setting__note">
        {WORD_COLOURS_WORDS.help}
      </p>
    </section>
  );
}

/**
 * The two pickers, from the site's read; a line instead where the site draws
 * them in code, and Retry where the read failed.
 */
function SitePartPickers({
  inCode,
  parts,
  read,
  draft,
  disabled,
  onChange,
}: {
  inCode: boolean;
  parts: SitePartsQuery;
  /** What is saved, as General shows it. */
  read: SitePartsRead | undefined;
  draft: Draft;
  disabled: boolean;
  onChange: (part: PagePart, choice: SitePartChoice) => void;
}): JSX.Element | null {
  if (inCode) {
    return <p className="nx-pb-setting__note">{HEADER_FOOTER_IN_CODE_LINE}</p>;
  }
  if (read === undefined) {
    return parts.error === null ? null : (
      <section className="nx-pb-site-homepage__line">
        <p>{SITE_PARTS_FAILED}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={parts.refetch}
        >
          Retry
        </Button>
      </section>
    );
  }
  return (
    <>
      {PARTS.map(part => (
        <SitePartPicker
          key={part}
          part={part}
          value={draft[part] ?? read[part]}
          options={read.options[part]}
          disabled={disabled}
          onChange={choice => onChange(part, choice)}
        />
      ))}
    </>
  );
}

/** One part's picker: the components marked for it, then None. */
function SitePartPicker({
  part,
  value,
  options,
  disabled,
  onChange,
}: {
  part: PagePart;
  value: SitePartChoice | null;
  options: readonly SitePartOption[];
  disabled: boolean;
  onChange: (choice: SitePartChoice) => void;
}): JSX.Element {
  const id = useId();
  const words = SITE_PART_WORDS[part];
  const shown = choiceValue(value);
  return (
    <section aria-labelledby={`${id}-label`} className="nx-pb-site-homepage">
      <Label
        id={`${id}-label`}
        htmlFor={id}
        className="nx-pb-site-homepage__label"
      >
        {words.label}
      </Label>
      <Select
        // Always controlled: an empty value shows the placeholder, so a
        // discarded choice never stays on screen.
        value={shown ?? ""}
        disabled={disabled}
        onValueChange={next => onChange(choiceOf(next))}
      >
        <SelectTrigger
          id={id}
          className="nx-pb-site-homepage__trigger"
          aria-describedby={`${id}-help`}
        >
          <SelectValue placeholder={words.placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map(option => (
            <SelectItem
              key={option.id}
              value={choiceValue({ kind: "component", id: option.id }) ?? ""}
            >
              {option.title.trim() === "" ? "Untitled" : option.title}
            </SelectItem>
          ))}
          <SelectItem value={choiceValue({ kind: "none" }) ?? ""}>
            {SITE_PART_NONE}
          </SelectItem>
        </SelectContent>
      </Select>
      <p id={`${id}-help`} className="nx-pb-setting__note">
        {words.help}
      </p>
    </section>
  );
}
