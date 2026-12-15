"use client";

/**
 * "Clean up unused…" on the Colours tab: every colour the site made that
 * nothing uses, listed ticked in a dialog, removed in one step.
 *
 * What is listed is the usage filter's own "unused" ({@link
 * cleanUpCandidates}), less the colours the open page uses, which may not be
 * saved yet. Built-in colours are never listed: they are never removed.
 *
 * The removal is the host's: it judges each colour again just before its
 * write, so one that became used since the list was read is kept and named
 * with where, and the rest go. The dialog then says what went and what
 * stayed; when all went, it closes.
 *
 * @module colour-cleanup
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nextlyhq/ui";
import * as React from "react";

import { COLOUR_SELECTION_WORDS } from "../../glossary/editor-words";
import { USAGE_COUNT_WORDS } from "../../glossary/words";
import { colourHexOf } from "../../styles/style-colour";

import { colourOrder } from "./colour-groups";
import { cleanUpCandidates } from "./colour-usage";
import type { VariableEntry, VariableGroup } from "./tokens-studio";
import { swatchStyle } from "./variable-swatch";
import {
  countedForGood,
  usageState,
  type VariablesAccess,
} from "./variable-usage";
import type { VariableUsageHere } from "./variable-usage-view";

/**
 * One colour a clean-up kept, with why in words that name it and where it
 * is used.
 *
 * @experimental Settles with the Colours tab's clean-up.
 */
export interface ColourKept {
  readonly id: string;
  readonly name: string;
  readonly reason: string;
}

/**
 * What a clean-up came to: the colours removed and the ones kept, by
 * identity; or why it could not be made at all.
 *
 * @experimental Settles with the Colours tab's clean-up.
 */
export type ColourCleanUpResult =
  | {
      readonly kind: "done";
      readonly removed: readonly string[];
      readonly kept: readonly ColourKept[];
    }
  | { readonly kind: "refused"; readonly reason: string };

/**
 * The host's clean-up: remove these colours, each judged on its own.
 *
 * @experimental Settles with the Colours tab's clean-up.
 */
export type CleanUpColours = (
  ids: readonly string[]
) => Promise<ColourCleanUpResult>;

/** "1 colour", "2 colours". */
function coloursWord(count: number): string {
  return `${count} ${count === 1 ? "color" : "colors"}`;
}

/** One listed colour: its row, its identity and the swatch it shows. */
interface Listed {
  readonly identity: string;
  readonly label: string;
  readonly light: string | undefined;
}

/**
 * The Colours tab's clean-up control and its dialog. Nothing where the view
 * lists no colours, the author may not change Design, or the host cannot
 * clean up.
 */
export function ColourCleanUp({
  groups,
  readOnly,
  onCleanUp,
  ...reading
}: {
  groups: readonly {
    readonly group: VariableGroup;
    readonly entries: readonly VariableEntry[];
  }[];
  readOnly: boolean;
  onCleanUp: CleanUpColours | undefined;
} & Omit<CleanUpReading, "colours">): React.JSX.Element | null {
  const colours = groups.find(group => group.group === "colours");
  if (readOnly || onCleanUp === undefined || colours === undefined) {
    return null;
  }
  return (
    <CleanUpDialog
      reading={{ ...reading, colours: colours.entries }}
      onCleanUp={onCleanUp}
    />
  );
}

/** What the dialog reads its list from. */
interface CleanUpReading {
  readonly colours: readonly VariableEntry[];
  readonly tokens: SiteTokenSet;
  readonly usage: VariableUsageHere | undefined;
  readonly usedOnPage: ReadonlySet<string> | undefined;
  /** Whether a colour is built in: the site's code or the engine supplies it. */
  readonly builtIn: (identity: string) => boolean;
}

/**
 * The colours listed, in the panel's order, whether more may come, and the
 * ones no counted page uses on a site whose count stays a floor for good.
 */
function listedOf(reading: CleanUpReading): {
  listed: Listed[];
  counting: boolean;
  uncounted: Listed[];
  /** Every colour asked about, in the panel's order. */
  order: readonly Listed[];
} {
  const byIdentity = new Map(
    reading.colours.map(entry => [entry.row.identity, entry])
  );
  const ordered = colourOrder(reading.tokens).flatMap(identity => {
    const entry = byIdentity.get(identity);
    if (entry === undefined) return [];
    const token = reading.tokens.tokens[entry.row.at];
    return [
      {
        identity,
        label: entry.label,
        light:
          token === undefined
            ? undefined
            : colourHexOf(token.values.light, undefined),
      },
    ];
  });
  const found = cleanUpCandidates(ordered, {
    stateOf: identity => usageState(reading.usage?.reachOf(identity)),
    builtIn: reading.builtIn,
    onPage: reading.usedOnPage,
    forGood: identity => countedForGood(reading.usage?.reachOf(identity)),
  });
  return { ...found, order: ordered };
}

/**
 * What the dialog lists. The colours no counted page uses join the list once
 * the pages no count covers are read and none of them uses them either;
 * unread, nothing is listed and nothing can be removed, since none can be
 * called unused.
 */
function shownList(
  candidates: ReturnType<typeof listedOf>,
  read: UncountedRead | undefined
): { listed: Listed[]; notListable: boolean; readingUncounted: boolean } {
  const waiting = candidates.uncounted.length > 0;
  if (waiting && read?.kind === "unchecked") {
    return { listed: [], notListable: true, readingUncounted: false };
  }
  if (read?.kind === "checked") {
    const unused = candidates.uncounted.filter(
      colour => !read.used.has(colour.identity)
    );
    return {
      listed: inPanelOrder(candidates.order, [...candidates.listed, ...unused]),
      notListable: false,
      readingUncounted: false,
    };
  }
  return {
    listed: candidates.listed,
    notListable: false,
    readingUncounted: !candidates.counting && read?.kind === "reading",
  };
}

/** Some of `order`'s colours, in its order. */
function inPanelOrder(
  order: readonly Listed[],
  some: readonly Listed[]
): Listed[] {
  const kept = new Set(some.map(colour => colour.identity));
  return order.filter(colour => kept.has(colour.identity));
}

/**
 * What the pages no count covers said of the colours asked about: still
 * being read, the ones used there, or not read in time.
 */
type UncountedRead =
  | { readonly kind: "reading" }
  | { readonly kind: "checked"; readonly used: ReadonlySet<string> }
  | { readonly kind: "unchecked" };

/**
 * The pages no count covers, read for `identities` while the dialog is open:
 * a bounded read each, at most a usage read's size at a time, so the list
 * ends either way. Unchecked where the host cannot read them, or any part of
 * the read came back unchecked or failed: nothing is then called unused.
 */
function useUncountedRead(
  open: boolean,
  access: VariablesAccess | undefined,
  identities: readonly string[]
): UncountedRead | undefined {
  const key = identities.join("\n");
  const [read, setRead] = React.useState<UncountedRead | undefined>(undefined);
  React.useEffect(() => {
    if (!open || key === "") {
      setRead(undefined);
      return;
    }
    const uncounted = access?.uncounted;
    if (uncounted === undefined) {
      setRead({ kind: "unchecked" });
      return;
    }
    const controller = new AbortController();
    setRead({ kind: "reading" });
    const asked = key.split("\n");
    void (async () => {
      const used = new Set<string>();
      for (let at = 0; at < asked.length; at += UNCOUNTED_READ_SIZE) {
        const answer = await uncounted(
          asked.slice(at, at + UNCOUNTED_READ_SIZE),
          controller.signal
        );
        if (!answer.checked) return { kind: "unchecked" } as const;
        for (const identity of answer.used) used.add(identity);
      }
      return { kind: "checked", used } as const;
    })()
      .catch(() => ({ kind: "unchecked" }) as const)
      .then(answer => {
        if (!controller.signal.aborted) setRead(answer);
      });
    return () => controller.abort();
  }, [open, access, key]);
  return read;
}

/** The most colours one read of the pages no count covers asks about. */
const UNCOUNTED_READ_SIZE = 50;

/** What the dialog shows once a clean-up kept some colours. */
interface Settled {
  readonly removed: number;
  readonly kept: readonly ColourKept[];
}

function CleanUpDialog({
  reading,
  onCleanUp,
}: {
  reading: CleanUpReading;
  onCleanUp: CleanUpColours;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  // Unticked rather than ticked, so a colour listed once its count arrives
  // is ticked as the rest are.
  const [unticked, setUnticked] = React.useState<ReadonlySet<string>>(
    new Set()
  );
  const [busy, setBusy] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | undefined>(undefined);
  const [settled, setSettled] = React.useState<Settled | undefined>(undefined);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const candidates = listedOf(reading);
  const counting = candidates.counting;
  const uncountedRead = useUncountedRead(
    open && !counting,
    reading.usage?.access,
    candidates.uncounted.map(colour => colour.identity)
  );
  const { listed, notListable, readingUncounted } = shownList(
    candidates,
    uncountedRead
  );
  // The list may still grow, so nothing is removed from a part of it: one
  // press on a list still being checked would not be the clean-up it names.
  const checking = counting || readingUncounted;
  const chosen = listed
    .filter(colour => !unticked.has(colour.identity))
    .map(colour => colour.identity);

  const show = (next: boolean): void => {
    if (next) {
      setUnticked(new Set());
      setRefusal(undefined);
      setSettled(undefined);
    }
    setOpen(next);
  };
  const remove = async (): Promise<void> => {
    setBusy(true);
    setRefusal(undefined);
    const result = await onCleanUp(chosen);
    setBusy(false);
    if (result.kind === "refused") setRefusal(result.reason);
    else if (result.kept.length === 0) setOpen(false);
    else setSettled({ removed: result.removed.length, kept: result.kept });
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="nx-colour-cleanup__open"
        onClick={() => show(true)}
      >
        Clean up unused…
      </button>
      <Dialog open={open} onOpenChange={show}>
        <DialogContent
          className="max-w-sm"
          data-colour-cleanup=""
          // Back to the control that opened it, which a click does not
          // always focus first.
          onCloseAutoFocus={event => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Clean up unused colors</DialogTitle>
            <DialogDescription>
              Colors you made that nothing on the site uses. Untick any you want
              to keep.
            </DialogDescription>
          </DialogHeader>
          {settled === undefined ? (
            <CleanUpChoices
              listed={listed}
              checking={checking}
              notListable={notListable}
              unticked={unticked}
              onTick={(identity, ticked) =>
                setUnticked(current => toggled(current, identity, !ticked))
              }
              refusal={refusal}
            />
          ) : (
            <CleanUpSettled settled={settled} />
          )}
          <DialogFooter>
            {settled === undefined ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => show(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy || checking || chosen.length === 0}
                  aria-busy={busy || undefined}
                  onClick={() => void remove()}
                >
                  {/* The selection bar's words for the same act, so none
                      chosen reads "Remove colors", not "Remove 0 colors". */}
                  {COLOUR_SELECTION_WORDS.removeGo(chosen.length)}
                </Button>
              </>
            ) : (
              <Button type="button" onClick={() => show(false)}>
                Done
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A set with one identity added or taken out. */
function toggled(
  set: ReadonlySet<string>,
  identity: string,
  present: boolean
): ReadonlySet<string> {
  const next = new Set(set);
  if (present) next.add(identity);
  else next.delete(identity);
  return next;
}

/** The colours to remove, each ticked, and what the dialog has to say. */
function CleanUpChoices({
  listed,
  checking,
  notListable,
  unticked,
  onTick,
  refusal,
}: {
  listed: readonly Listed[];
  /** Whether the list may still grow. */
  checking: boolean;
  /** The pages no count covers could not be read: none can be called unused. */
  notListable: boolean;
  unticked: ReadonlySet<string>;
  onTick: (identity: string, ticked: boolean) => void;
  refusal: string | undefined;
}): React.JSX.Element {
  const id = React.useId();
  return (
    <div className="nx-colour-cleanup">
      {checking ? (
        <p className="nx-colour-cleanup__note" role="status">
          {USAGE_COUNT_WORDS.stillChecking}
        </p>
      ) : null}
      {notListable ? (
        <p className="nx-colour-cleanup__note" role="status">
          {USAGE_COUNT_WORDS.unusedNotListable}
        </p>
      ) : null}
      {listed.length === 0 && !checking && !notListable ? (
        <p className="nx-colour-cleanup__note">
          Every color you made is in use.
        </p>
      ) : null}
      {listed.length === 0 ? null : (
        <ul className="nx-colour-cleanup__list">
          {listed.map(colour => (
            <li key={colour.identity} className="nx-colour-cleanup__row">
              <Checkbox
                id={`${id}-${colour.identity}`}
                aria-label={colour.label}
                checked={!unticked.has(colour.identity)}
                onCheckedChange={checked =>
                  onTick(colour.identity, checked === true)
                }
              />
              <span
                className="nx-vars__swatch nx-vars__swatch--main"
                aria-hidden="true"
                style={swatchStyle(colour.light)}
              />
              <label
                className="nx-colour-cleanup__name"
                htmlFor={`${id}-${colour.identity}`}
                title={colour.label}
              >
                {colour.label}
              </label>
            </li>
          ))}
        </ul>
      )}
      {refusal === undefined ? null : (
        <p className="nx-colour-cleanup__alert" role="alert">
          {refusal}
        </p>
      )}
    </div>
  );
}

/** What a clean-up that kept some colours did: what went, and what stayed. */
function CleanUpSettled({ settled }: { settled: Settled }): React.JSX.Element {
  const one = settled.kept.length === 1;
  return (
    <div className="nx-colour-cleanup" role="status">
      <p className="nx-colour-cleanup__note">
        {settled.removed === 0
          ? "No color was removed."
          : `Removed ${coloursWord(settled.removed)}.`}
      </p>
      <p className="nx-colour-cleanup__note">
        {one ? "Kept, as it's in use now:" : "Kept, as they're in use now:"}
      </p>
      <ul className="nx-colour-cleanup__list">
        {settled.kept.map(kept => (
          <li key={kept.id} className="nx-colour-cleanup__kept">
            {kept.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}
