/**
 * The Forms section's Visitor words screen: the words every form shows
 * visitors that no form's author wrote, changed per language.
 *
 * Each word is a settings row under a heading for where visitors meet it: a
 * label saying where it shows, a line saying when and what it reads while
 * nothing is saved (the default, which a developer may have set in code),
 * and a box whose placeholder is that default, so an empty box means "use
 * the default". A word that drops a placeholder its rule needs is refused
 * beside its box as it is typed, and again by the route.
 *
 * One language at a time: the header's select, shown where the site has more
 * than one, switches language and asks before discarding unsaved changes; a
 * link, Back or closing the tab asks the admin's own question (`LeaveGuard`).
 * The save bar counts the changes in the language shown, a save is made from
 * the version read (someone else's save in between is refused, not
 * overwritten), and the language is read again after it.
 *
 * @module admin/components/visitor-words/VisitorWordsPage
 */
import {
  Alert,
  AlertDescription,
  apiErrorMessage,
  Badge,
  Breadcrumbs,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldShell,
  FormActions,
  FormSection,
  Input,
  isApiError,
  LeaveGuard,
  PageFrame,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/plugin-sdk/admin";
import type { JSX } from "react";

import type { VisitorWords } from "../../../utils/visitor-words";
import type { VisitorWordRow } from "../../../visitor-words-contract";

import {
  languageName,
  languageWord,
  useVisitorWords,
  type Draft,
  type VisitorWordsState,
  type Words,
} from "./use-visitor-words";
import { WORD_GROUPS, type WordRow } from "./word-rows";

/** "1 word changed in French", "3 words changed in French". */
function changedText(count: number, language: string): string {
  return `${count} ${count === 1 ? "word" : "words"} changed in ${languageWord(language)}`;
}

/** The screen. */
export function VisitorWordsPage(): JSX.Element {
  const state = useVisitorWords();
  const { shown, draft } = state;
  return (
    // A link, Back or closing the tab asks first while words are unsaved:
    // the admin's own question, the one its editors ask.
    <LeaveGuard isDirty={state.changed.length > 0}>
      <PageFrame type="form">
        <PageHeader
          title="Visitor words"
          description="The words every form shows visitors that no form's author wrote. Leave a box empty to use the default."
          breadcrumbs={
            <Breadcrumbs
              items={[{ label: "Forms" }, { label: "Visitor words" }]}
            />
          }
          actions={
            shown !== undefined && shown.languages.length > 1 ? (
              <LanguageSelect
                languages={shown.languages}
                value={draft?.language ?? shown.language}
                onChange={state.choose}
                disabled={state.locked}
              />
            ) : undefined
          }
        />
        <Body state={state} />
        <DiscardDialog
          language={draft?.language}
          count={state.changed.length}
          open={state.switchTo !== null}
          keep={state.keepEditing}
          discard={state.discardAndSwitch}
        />
      </PageFrame>
    </LeaveGuard>
  );
}

/** A refusal of the read, the read under way, or the words to edit. */
function Body({ state }: { state: VisitorWordsState }): JSX.Element {
  const { read, draft, shown } = state;
  if (read.error !== null && read.data === undefined) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {isApiError(read.error) && read.error.status === 403
            ? "You can't change the words visitors see on forms."
            : apiErrorMessage(read.error)}
        </AlertDescription>
      </Alert>
    );
  }
  if (draft === null || shown === undefined) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Loading the visitor words…
      </p>
    );
  }
  return <Editor state={state} draft={draft} rows={shown.words} />;
}

/** The words of the language shown, what stops a save, and the save bar. */
function Editor({
  state,
  draft,
  rows,
}: {
  state: VisitorWordsState;
  draft: Draft;
  rows: readonly VisitorWordRow[];
}): JSX.Element {
  const count = state.changed.length;
  const blocked = Object.keys(state.problems).length > 0;
  return (
    <>
      {state.notices.stale !== null ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{state.notices.stale}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={state.reload}
            >
              Reload
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {state.notices.failure !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{state.notices.failure}</AlertDescription>
        </Alert>
      ) : null}
      <WordSections
        rows={rows}
        draft={draft}
        problems={state.problems}
        change={state.change}
        locked={state.locked}
      />
      <FormActions
        dirty={count > 0}
        {...(count > 0 ? { message: changedText(count, draft.language) } : {})}
      >
        <Button
          type="button"
          variant="outline"
          disabled={count === 0 || state.locked}
          onClick={state.cancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          disabled={count === 0 || state.locked || blocked}
          onClick={state.save}
        >
          {state.saving ? "Saving…" : "Save changes"}
        </Button>
      </FormActions>
    </>
  );
}

/** The header's language select: "Words in French (fr)". */
function LanguageSelect({
  languages,
  value,
  onChange,
  disabled,
}: {
  languages: readonly string[];
  value: string;
  onChange: (language: string) => void;
  /** While a save is under way: its answer is for the language shown. */
  disabled: boolean;
}): JSX.Element {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      {/* Named in full, as it reads: the trigger's own content names only
          the language. */}
      <SelectTrigger
        aria-label={`Words in ${languageName(value)}`}
        className="w-auto bg-background text-foreground"
      >
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-muted-foreground">Words in</span>
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent>
        {languages.map(language => (
          <SelectItem key={language} value={language}>
            {languageName(language)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Every word, under the heading of where visitors meet it. */
function WordSections({
  rows,
  draft,
  problems,
  change,
  locked,
}: {
  rows: readonly VisitorWordRow[];
  draft: Draft;
  problems: Words;
  change: (key: keyof VisitorWords, text: string) => void;
  /** While a save is under way, whose answer replaces the words shown. */
  locked: boolean;
}): JSX.Element {
  const byKey = new Map(rows.map(row => [row.key, row]));
  return (
    <div className="space-y-6">
      {WORD_GROUPS.map(group => (
        <FormSection key={group.title} label={group.title}>
          {group.rows.flatMap(row => {
            const read = byKey.get(row.key);
            return read === undefined
              ? []
              : [
                  <WordField
                    key={row.key}
                    row={row}
                    read={read}
                    text={draft.words[row.key] ?? ""}
                    problem={problems[row.key]}
                    change={text => change(row.key, text)}
                    locked={locked}
                  />,
                ];
          })}
        </FormSection>
      ))}
    </div>
  );
}

/** One word's row: its label, when it shows and its default, and its box. */
function WordField({
  row,
  read,
  text,
  problem,
  change,
  locked,
}: {
  row: WordRow;
  read: VisitorWordRow;
  text: string;
  problem: string | undefined;
  change: (text: string) => void;
  locked: boolean;
}): JSX.Element {
  return (
    <FieldShell
      layout="row"
      label={row.label}
      description={
        <>
          {row.description}{" "}
          <span className="text-foreground">Default: “{read.fallback}”</span>
          {read.fromCode ? (
            <>
              {" "}
              <Badge variant="outline">Set in code</Badge>
            </>
          ) : null}
        </>
      }
      error={problem}
    >
      {field => (
        <div className="flex items-center gap-2">
          <Input
            id={field.id}
            aria-describedby={field.describedBy}
            aria-invalid={field.invalid}
            value={text}
            readOnly={locked}
            placeholder={read.fallback}
            onChange={event => change(event.target.value)}
          />
          {/* Always there, so the box keeps its width as the first letter
              is typed; it has nothing to do while the box is empty. */}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={text === "" || locked}
            aria-label={`Use default for ${row.label}`}
            onClick={() => change("")}
          >
            Use default
          </Button>
        </div>
      )}
    </FieldShell>
  );
}

/** Asked before a language switch drops unsaved changes. */
function DiscardDialog({
  language,
  count,
  open,
  keep,
  discard,
}: {
  language: string | undefined;
  count: number;
  open: boolean;
  keep: () => void;
  discard: () => void;
}): JSX.Element {
  const name = language === undefined ? "" : languageWord(language);
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) keep();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Discard your changes to the {name} words?</DialogTitle>
          <DialogDescription>
            {count === 1
              ? "1 word isn't saved."
              : `${count} words aren't saved.`}{" "}
            Switching language drops {count === 1 ? "it" : "them"}.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {/* First, so Enter and the dialog's first focus keep the work. */}
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Keep editing
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" onClick={discard}>
            Discard changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
