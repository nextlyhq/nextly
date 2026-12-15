"use client";

/**
 * Settings → Site → Advanced: the CSS variable prefix the site's variables
 * are written under (`--site-` unless changed).
 *
 * A change breaks any CSS of the site's own that names the old prefix, so it
 * is a site setting under the site permission, it asks first, and the
 * question says what it leaves behind: the site's own CSS, and any shadow
 * that names a colour variable through the old prefix (counted by the
 * route's dry run). A prefix the engine refuses is refused here, as the
 * engine words it, before anything is sent.
 *
 * Where the site's code sets a prefix and one saved here is in use, the
 * section says "Changed here" with the code's prefix and "Use the code
 * value"; where the code locks it, the field is read-only and says "Set by
 * your developer".
 *
 * @module admin/editor/site-settings/site-css-prefix-setting
 */
import { resolveTokenPrefix } from "@nextlyhq/blocks-engine";
import { CodeValueMark } from "@nextlyhq/builder/shell";
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Input,
  Label,
} from "@nextlyhq/ui";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import { useId, useState, type JSX } from "react";

import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_CSS_PREFIX_ROUTE_PATH,
  type SiteCssPrefixDryRun,
  type SiteCssPrefixRead,
  type SiteCssPrefixRequest,
  type SiteCssPrefixSaved,
} from "../../../library-contract";

/** A mutation route's answer: its message and the item it carries. */
interface Envelope<T> {
  readonly message: string;
  readonly item: T;
}

/** One request to the prefix route, answered with its item. */
async function sendPrefix<T>(body: SiteCssPrefixRequest): Promise<T> {
  const answer = await writePluginRoute<Envelope<T>>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_CSS_PREFIX_ROUTE_PATH,
    body,
  });
  if (answer === undefined) {
    throw new Error("The site did not answer. Try again.");
  }
  return answer.item;
}

/** Where a change stands: asked about, being saved, done or refused. */
type Step =
  | { kind: "idle" }
  | { kind: "counting" }
  | { kind: "confirming"; uses: number; complete: boolean }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "failed"; message: string };

/** The note under the field: what a change asks of the site's own CSS. */
function ownCssNote(current: string): string {
  return `Your site's own CSS that uses ${current} names must change too.`;
}

/**
 * The confirmation's line about shadows that name a colour variable through
 * the old prefix, or nothing when none does. A count the usage index could
 * not finish is a lower bound, and says so.
 */
function shadowsNote(uses: number, complete: boolean): string | null {
  if (uses === 0) return null;
  const count = complete ? `${uses}` : `At least ${uses}`;
  const shadows =
    uses === 1
      ? "shadow uses a color variable"
      : "shadows use a color variable";
  return `${count} ${shadows} through the old prefix. They lose that color until you pick it again.`;
}

/**
 * What the section says of a prefix the site's code sets that the engine
 * refuses: why the pages are written under another, in the engine's own
 * words. Nothing for one it takes: the field shows it, and one changed here
 * is marked "Changed here" beside the code's.
 */
function codeRefusalNote(code: string): string | undefined {
  const { refusal } = resolveTokenPrefix(code);
  return refusal === undefined
    ? undefined
    : `Your site's code sets ${code}, which can't be used: ${refusal}`;
}

/** The message a refused request carries, else a plain fallback. */
function messageOf(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message !== ""
    ? reason.message
    : fallback;
}

/**
 * The Advanced section of Settings → Site. `reread` reads the Site tab
 * again; `refreshStyle` reads the site style again, so the canvas and the
 * Design panel's code names are written under the new prefix at once.
 */
export function SiteCssPrefixSetting({
  prefix,
  reread,
  refreshStyle,
}: {
  prefix: SiteCssPrefixRead;
  reread: () => void;
  refreshStyle: () => void;
}): JSX.Element {
  const id = useId();
  const noteId = `${id}-note`;
  const refusalId = `${id}-refusal`;
  // The typed prefix, or null while the field shows the current one.
  const [draft, setDraft] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  // A prefix the site's code locks is shown, never changed here.
  const locked = prefix.locked === true;
  const value = draft ?? prefix.current;
  const changed = value !== prefix.current;
  // The engine's own verdict, so what is refused here is exactly what the
  // compiler would refuse to write under.
  const refusal = changed ? resolveTokenPrefix(value).refusal : undefined;
  const busy =
    step.kind === "counting" ||
    step.kind === "saving" ||
    step.kind === "confirming";

  // First the dry run, so the question can say what the change leaves behind.
  const askFor = (next: string): void => {
    setStep({ kind: "counting" });
    sendPrefix<SiteCssPrefixDryRun>({ prefix: next, dryRun: true }).then(
      counted =>
        setStep({
          kind: "confirming",
          uses: counted.oldPrefixUses,
          complete: counted.usesComplete,
        }),
      (reason: unknown) =>
        setStep({
          kind: "failed",
          message: messageOf(reason, "The prefix could not be checked."),
        })
    );
  };

  const ask = (): void => {
    // A locked prefix's field is read-only, so it is never changed.
    if (!changed || refusal !== undefined || busy) return;
    askFor(value);
  };

  // "Use the code value": the code's prefix, asked about and confirmed as
  // any change is, since the site's own CSS may name the current one. The
  // route stores nothing for it, and the code's prefix applies again.
  const useCode = (): void => {
    // Offered only while nothing is in flight (the mark waits on `busy`).
    if (prefix.code === undefined) return;
    // The prefix the site uses without a saved one: the code's, or where the
    // engine refuses the code's, the one it writes under instead.
    const code = resolveTokenPrefix(prefix.code).prefix;
    setDraft(code);
    askFor(code);
  };

  const confirm = (): void => {
    setStep({ kind: "saving" });
    sendPrefix<SiteCssPrefixSaved>({ prefix: value }).then(
      () => {
        setDraft(null);
        setStep({ kind: "saved" });
        reread();
        refreshStyle();
      },
      (reason: unknown) =>
        setStep({
          kind: "failed",
          message: messageOf(reason, "The prefix could not be changed."),
        })
    );
  };

  const shadows =
    step.kind === "confirming" ? shadowsNote(step.uses, step.complete) : null;

  return (
    <section aria-labelledby={`${id}-title`} className="nx-pb-site-prefix">
      <h3 id={`${id}-title`} className="nx-pb-setting__title">
        Advanced
      </h3>
      <div className="nx-pb-site-prefix__field">
        <Label htmlFor={id}>CSS variable prefix</Label>
        {/* Not a form: Settings is drawn inside the page's own form. */}
        <div className="nx-pb-site-prefix__row">
          <Input
            id={id}
            className="nx-pb-site-prefix__input"
            value={value}
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            disabled={step.kind === "saving"}
            readOnly={locked}
            aria-invalid={refusal !== undefined}
            aria-describedby={describedBy(refusal, locked, {
              refusalId,
              noteId,
            })}
            onKeyDown={event => {
              // Enter asks, as the button does. The Site tab already keeps
              // Enter in a field from submitting the page.
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                ask();
              }
            }}
            onChange={event => {
              setDraft(event.target.value);
              if (step.kind === "saved" || step.kind === "failed") {
                setStep({ kind: "idle" });
              }
            }}
          />
          {locked ? null : (
            <ChangePrefixButton
              counting={step.kind === "counting"}
              disabled={!changed || refusal !== undefined || busy}
              onClick={ask}
            />
          )}
          {changed && !busy ? (
            // Outline at the main button's size, as every Cancel beside one.
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setDraft(null);
                setStep({ kind: "idle" });
              }}
            >
              Cancel
            </Button>
          ) : null}
        </div>
        {refusal === undefined ? null : (
          <p id={refusalId} role="alert" className="nx-pb-setting__refusal">
            {refusal}
          </p>
        )}
        <OwnCssNote id={noteId} current={prefix.current} locked={locked} />
        <PrefixFromCode prefix={prefix} busy={busy} onUseCode={useCode} />
        <StepWords step={step} />
      </div>
      <AlertDialog
        open={step.kind === "confirming"}
        onOpenChange={open => {
          // Only a question still being asked goes back to idle: confirming
          // has already moved on to saving by the time the dialog closes,
          // and that save keeps the field held until it answers.
          if (!open) {
            setStep(now =>
              now.kind === "confirming" ? { kind: "idle" } : now
            );
          }
        }}
      >
        <AlertDialogContent className="nx-builder-tokens">
          <AlertDialogHeader>
            <AlertDialogTitle>{`Change the prefix to ${value}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {`The canvas and every published page switch to ${value} names at once. ${ownCssNote(prefix.current)}`}
            </AlertDialogDescription>
            {shadows === null ? null : (
              <p className="nx-pb-site-prefix__shadows">{shadows}</p>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep {prefix.current}</AlertDialogCancel>
            <AlertDialogAction onClick={confirm}>
              Change prefix
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/**
 * What a change asks of the site's own CSS, or nothing where the code locks
 * the prefix: it can't be changed here, so nothing is asked.
 */
function OwnCssNote({
  id,
  current,
  locked,
}: {
  id: string;
  current: string;
  locked: boolean;
}): JSX.Element | null {
  if (locked) return null;
  return (
    <p id={id} className="nx-pb-setting__note">
      {ownCssNote(current)}
    </p>
  );
}

/** The field's description: the refusal first, then the note, as drawn. */
function describedBy(
  refusal: string | undefined,
  locked: boolean,
  ids: { refusalId: string; noteId: string }
): string | undefined {
  const parts = [
    ...(refusal === undefined ? [] : [ids.refusalId]),
    ...(locked ? [] : [ids.noteId]),
  ];
  return parts.length === 0 ? undefined : parts.join(" ");
}

/** "Change prefix", working while the dry run counts. */
function ChangePrefixButton({
  counting,
  disabled,
  onClick,
}: {
  counting: boolean;
  disabled: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={disabled}
      onClick={onClick}
    >
      {counting ? (
        <Loader2
          className="nx-pb-setting__icon nx-pb-setting__icon--working"
          aria-hidden="true"
        />
      ) : null}
      Change prefix
    </Button>
  );
}

/**
 * What the section says of the prefix the site's code sets, if it sets one:
 * the mark ("Changed here" or "Set by your developer"), and why the engine
 * refuses the code's own where it does.
 */
function PrefixFromCode({
  prefix,
  busy,
  onUseCode,
}: {
  prefix: SiteCssPrefixRead;
  busy: boolean;
  onUseCode: () => void;
}): JSX.Element | null {
  if (prefix.code === undefined) return null;
  const refused = codeRefusalNote(prefix.code);
  return (
    <>
      <CodeValueMark
        state={{
          changed: prefix.changed === true,
          locked: prefix.locked === true,
        }}
        codeValue={prefix.code}
        disabled={busy}
        onUseCode={onUseCode}
      />
      {refused === undefined ? null : (
        <p className="nx-pb-setting__note">{refused}</p>
      )}
    </>
  );
}

/** Where a change stands, in the Site tab's save words. */
function StepWords({ step }: { step: Step }): JSX.Element | null {
  if (step.kind === "saving") {
    return (
      <p role="status" className="nx-pb-setting__status">
        <Loader2
          className="nx-pb-setting__icon nx-pb-setting__icon--working"
          aria-hidden="true"
        />
        Saving…
      </p>
    );
  }
  if (step.kind === "saved") {
    return (
      <p role="status" className="nx-pb-setting__status">
        <Check
          className="nx-pb-setting__icon nx-pb-setting__icon--success"
          aria-hidden="true"
        />
        Saved
      </p>
    );
  }
  if (step.kind === "failed") {
    return (
      <p
        role="alert"
        className="nx-pb-setting__status nx-pb-setting__status--failed"
      >
        <AlertCircle
          className="nx-pb-setting__icon nx-pb-setting__icon--fixed"
          aria-hidden="true"
        />
        {step.message}
      </p>
    );
  }
  return null;
}
