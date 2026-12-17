/**
 * Where a block added from the panel goes, said in words: "Adding inside
 * Hero, at the end", "Adding after Heading, inside Hero", "Adding at the end
 * of the page", "Adding between Hero and Pricing". One place says it, so the
 * Add panel, the Components panel, the editor's search and the sentence an
 * insert is announced with name a place the same way.
 *
 * @module insert-placement-words
 */
import { findNode, type BlockDocument } from "@nextlyhq/blocks-engine";
import { TooltipProvider } from "@nextlyhq/ui";
import { CornerDownRight } from "lucide-react";
import * as React from "react";

import { ADD_PLACE_LINE_WORDS } from "../../glossary/words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import { layerLabel } from "../layers/layers";

import type { InsertionCandidate } from "./inserter";
import type { PlaceChoice } from "./insertion-candidates";

/**
 * One piece of a place's words: a place named by a block ("after Heading",
 * drawn bold), or the plain words between them.
 */
interface PlacePart {
  readonly text: string;
  readonly named: boolean;
}

/**
 * A place's words, in pieces: where it is beside or in a block, named as
 * Layers names it, then, where that place is itself inside a block, which.
 */
function placeParts(
  document: BlockDocument,
  candidate: InsertionCandidate
): readonly PlacePart[] {
  const named = (text: string): PlacePart => ({ text, named: true });
  const plain = (text: string): PlacePart => ({ text, named: false });
  const name = (id: string | undefined): string => {
    const node = id === undefined ? undefined : findNode(document.nodes, id);
    // The ids come from this same document, so the guard holds; the words
    // still say something true if it ever does not.
    return node === undefined ? "the selected block" : layerLabel(node);
  };
  if (candidate.kind === "document-end") {
    return [plain("at the end of the page")];
  }
  if (candidate.kind === "inside") {
    return [named(`inside ${name(candidate.insideId)}`), plain(", at the end")];
  }
  const beside =
    candidate.kind !== "between"
      ? `after ${name(candidate.afterId)}`
      : candidate.afterId === undefined
        ? `before ${name(candidate.beforeId)}`
        : `between ${name(candidate.afterId)} and ${name(candidate.beforeId)}`;
  const parentId = candidate.at.parentId;
  return parentId === undefined
    ? [named(beside)]
    : [named(beside), plain(", "), named(`inside ${name(parentId)}`)];
}

/** A place in plain words: "inside Hero, at the end", "after Heading, inside Hero". */
export function placeWords(
  document: BlockDocument,
  candidate: InsertionCandidate
): string {
  return placeParts(document, candidate)
    .map(part => part.text)
    .join("");
}

/** "Adding after Heading, inside Hero", say, with the places in bold. */
export function placementWords(
  lead: string,
  document: BlockDocument,
  candidate: InsertionCandidate
): React.ReactNode {
  return (
    <>
      {`${lead} `}
      {placeParts(document, candidate).map((part, index) =>
        part.named ? <b key={index}>{part.text}</b> : part.text
      )}
    </>
  );
}

/** The same place as one plain sentence, for a tile's description. */
export function placementSentence(
  lead: string,
  document: BlockDocument,
  candidate: InsertionCandidate
): string {
  return `${lead} ${placeWords(document, candidate)}.`;
}

/**
 * What an insert is announced with: "Heading added inside Hero, at the end".
 * Read from the page as it was before the insert, where the place was named.
 */
export function insertedAnnouncement(
  label: string,
  document: BlockDocument,
  candidate: InsertionCandidate
): string {
  return `${label} added ${placeWords(document, candidate)}`;
}

/** What the switch is called, for a screen reader, as one group. */
const PLACE_SWITCH_LABEL = "Where the next block goes";

/**
 * The Add panel's place line while a block that holds blocks is selected:
 * "Inside <name> · After it", two halves of one switch. The pressed half is
 * where the next click adds; pressing the other flips it for that add.
 *
 * A half that can't take the block in question stays focusable, marked
 * `aria-disabled`, and says why on hover and focus: a disabled button would
 * hide its reason from the keyboard. A polite live region beside it says the
 * place in words, so a screen reader hears each change.
 */
export function PlaceSwitch({
  document,
  selectedId,
  shown,
  refusals,
  status,
  flash,
  onChoose,
}: {
  document: BlockDocument;
  /** The selected block the halves are inside and after. */
  selectedId: string;
  /** The half the next click uses. */
  shown: PlaceChoice;
  /** Why a half can't take the block in question, for each half that can't. */
  refusals: Readonly<Partial<Record<PlaceChoice, string>>>;
  /** The shown place in words, "Adding inside Box, at the end". */
  status: string;
  /** The canvas press the panel answered, while the line is highlighted. */
  flash: number | undefined;
  onChoose: (choice: PlaceChoice) => void;
}): React.JSX.Element {
  const id = React.useId();
  const node = findNode(document.nodes, selectedId);
  const name = node === undefined ? "the selected block" : layerLabel(node);
  const half = (choice: PlaceChoice, words: string): React.JSX.Element => {
    const refusal = refusals[choice];
    const reasonId = `${id}-${choice}-why`;
    const button = (
      <button
        type="button"
        className="nx-place-switch__half"
        aria-pressed={shown === choice}
        aria-disabled={refusal === undefined ? undefined : true}
        aria-describedby={refusal === undefined ? undefined : reasonId}
        onClick={() => {
          if (refusal === undefined) onChoose(choice);
        }}
        // The palette around it takes Enter for its highlighted tile and the
        // arrows for its highlight; on a half they are the half's own.
        onKeyDown={event => {
          if (SWITCH_KEEPS_KEYS.has(event.key)) event.stopPropagation();
        }}
      >
        {words}
      </button>
    );
    // Always wrapped, the tooltip only switched off, so the half stays one
    // element and keeps focus as the pointed tile changes what it can take.
    return (
      <ChromeTooltip content={refusal ?? ""} disabled={refusal === undefined}>
        {button}
      </ChromeTooltip>
    );
  };
  // Each refused half's reason, for its description, kept out from between
  // the halves so they stay side by side.
  const reasons = (["inside", "after"] as const).map(choice =>
    refusals[choice] === undefined ? null : (
      <span key={choice} id={`${id}-${choice}-why`} className="nx-sr-only">
        {refusals[choice]}
      </span>
    )
  );
  return (
    <TooltipProvider delayDuration={300}>
      <div
        className="nx-insert-panel__placement"
        data-switch=""
        data-flash={flash === undefined ? undefined : ""}
      >
        <CornerDownRight aria-hidden="true" size={14} />
        <span aria-hidden="true">Add:</span>
        <span
          role="group"
          aria-label={PLACE_SWITCH_LABEL}
          className="nx-place-switch"
        >
          {half("inside", `Inside ${name}`)}
          {half("after", "After it")}
        </span>
        {reasons}
        <span className="nx-sr-only" aria-live="polite">
          {status}
        </span>
      </div>
    </TooltipProvider>
  );
}

/** The keys a switch half keeps from the palette around it. */
const SWITCH_KEEPS_KEYS: ReadonlySet<string> = new Set([
  "Enter",
  " ",
  "ArrowDown",
  "ArrowUp",
  "Home",
  "End",
]);

/**
 * "End of page", beside the Add panel's place line while it names any other
 * place: the next block goes at the end of the page instead.
 *
 * A button drawn as a link, outside the line's live region so the region
 * says the place alone; what it does is its description, since its words
 * lean on the line beside them. It keeps Enter, Space and the arrows from
 * the palette around it, as the switch's halves do, so Enter chooses it
 * rather than adding the highlighted tile.
 */
export function EndOfPageLink({
  onChoose,
}: {
  onChoose: () => void;
}): React.JSX.Element {
  const id = React.useId();
  return (
    <>
      <button
        type="button"
        className="nx-insert-panel__link nx-insert-panel__end-of-page"
        aria-describedby={`${id}-does`}
        onClick={onChoose}
        onKeyDown={event => {
          if (SWITCH_KEEPS_KEYS.has(event.key)) event.stopPropagation();
        }}
      >
        {ADD_PLACE_LINE_WORDS.endOfPage}
      </button>
      <span id={`${id}-does`} className="nx-sr-only">
        {ADD_PLACE_LINE_WORDS.endOfPageDoes}
      </span>
    </>
  );
}
