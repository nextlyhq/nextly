"use client";

/**
 * Where Page checks open: a quiet count beside Publish, "2 checks", or
 * "Checks" with a tick at none, which opens the list. Pressing an item
 * selects its block, brings it into view and opens the setting that fixes
 * it; the list then gives way to a slim bar under the count, "Check 2 of 5",
 * with Previous, Next and All checks, so the inspector where the fix opens
 * stays uncovered.
 *
 * The checks run over the draft the editor holds, unsaved changes included,
 * each time it changes, so the count, the list and the bar follow the
 * author's fixes as they type. Nothing here touches Save or Publish: what
 * holds publishing back is listed because Publish itself refuses it (a field
 * its rules refuse), first, and counted apart from the suggestions, which
 * nothing reads.
 *
 * @module page-checks/page-checks-chip
 */
import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  X,
} from "lucide-react";
import * as React from "react";

import { revealNode } from "../canvas/reveal-node";
import { BuilderPopoverContent } from "../popups/builder-popover";
import { ShowInspectorContext } from "../shell/show-inspector";
import type { EditorState } from "../store/editor-state";

import { CORE_PAGE_CHECKS } from "./core-checks";
import {
  fixNeighbour,
  fixStep,
  fixStepWords,
  type FixPlace,
  type FixStep,
} from "./fix-walk";
import {
  pageCheckCounts,
  pageCheckGroups,
  runPageChecks,
  type CheckedPage,
  type PageCheckCounts,
  type PageCheck,
  type PageFinding,
} from "./page-checks";
import { checkCountWords, PageChecksList } from "./page-checks-list";

/** How long "All clear" stays before the bar goes, in ms. */
const ALL_CLEAR_FOR = 4000;

export interface PageChecksChipProps {
  /** The draft the checks judge, and the selection a fix moves. */
  readonly editor: Pick<EditorState, "document" | "select" | "askSetting">;
  /** The canvas, where a fixed block is brought into view. */
  readonly canvas: HTMLElement | null;
  /** The checks to run; the builder's own by default. */
  readonly checks?: readonly PageCheck[];
  /** The page's block definitions; the registry by default. */
  readonly blocks?: CheckedPage["blocks"];
  /** The header and footer drawn around the page, read with it. */
  readonly regions?: CheckedPage["regions"];
  /** The definitions the page's component placements are drawn from. */
  readonly definitions?: CheckedPage["definitions"];
  /** The site's variables, which colours written as one are read through. */
  readonly tokens?: CheckedPage["tokens"];
  /** The site's shared styles, its edits to block types' looks among them. */
  readonly namedClasses?: CheckedPage["namedClasses"];
  /** Opens the document's settings at a tab, for a fix found there. */
  readonly onOpenSettingsTab?: (tab: string) => void;
  /** What the editor knows of the page beyond its document (`page-facts`). */
  readonly facts?: CheckedPage["facts"];
  /**
   * Shows the document's field at a form path, for a finding on the page's
   * own fields (one its Publish would refuse): the editor's Details, at the
   * field. Without it, such a finding selects nothing.
   */
  readonly onShowField?: (path: string) => void;
  /**
   * Brings the canvas into view, before a finding on a block selects it,
   * where the editor may be showing something else in its place (Details).
   */
  readonly onShowCanvas?: () => void;
}

/** Whether the list, the bar, or neither is open. */
type Opened = "closed" | "list" | "bar";

/** What a count of checks is called: "2 checks", "1 check". */
function countName(count: number): string {
  return `${String(count)} ${count === 1 ? "check" : "checks"}`;
}

/**
 * The chip's name, in full whatever the bar draws of its words: how many,
 * then how many hold publishing back and how many are suggestions, as the
 * list's head says it.
 */
function chipName(counts: PageCheckCounts, holdsKnown: boolean): string {
  const count = counts.holds + counts.suggestions;
  return count === 0
    ? "Checks: nothing needs attention"
    : `${countName(count)}: ${checkCountWords(counts, holdsKnown).replace(" · ", ", ")}`;
}

/**
 * The count's words: "2 checks", or "Checks" beside a tick at none. The
 * word after a count is one the editor's top bar sets aside once it is
 * crowded (`data-topbar-word`), so the count and the dot stay. Its space
 * goes with it, so the bar's measure takes back exactly what it frees.
 * Inline in one span, so at rest the words are drawn as one run.
 */
function chipWords(count: number): React.JSX.Element | string {
  if (count === 0) return "Checks";
  const name = countName(count);
  const at = name.indexOf(" ");
  return (
    <span>
      {name.slice(0, at)}
      <span data-topbar-word="">{name.slice(at)}</span>
    </span>
  );
}

/**
 * The walk through the list while fixing: where the author is, kept by the
 * finding's key and its index as last seen, and "All clear" shown for a
 * moment once nothing is left before the bar closes.
 */
function useFixWalk(
  findings: readonly PageFinding[],
  opened: Opened,
  close: () => void
): {
  readonly step: FixStep | undefined;
  readonly goTo: (finding: PageFinding) => void;
} {
  const [place, setPlace] = React.useState<FixPlace | undefined>(undefined);
  const step = place === undefined ? undefined : fixStep(findings, place);
  const at = step?.kind === "at" ? step.index : undefined;
  // The index follows the finding while it moves, so a fix of the finding
  // itself leaves Next where the author was.
  React.useEffect(() => {
    if (at !== undefined) {
      setPlace(current =>
        current === undefined || current.index === at
          ? current
          : { ...current, index: at }
      );
    }
  }, [at]);
  const clear = opened === "bar" && step?.kind === "clear";
  const closeLater = React.useRef(close);
  closeLater.current = close;
  React.useEffect(() => {
    if (!clear) return;
    const timer = setTimeout(() => closeLater.current(), ALL_CLEAR_FOR);
    return () => clearTimeout(timer);
  }, [clear]);
  const goTo = React.useCallback(
    (finding: PageFinding) =>
      setPlace({
        key: finding.key,
        index: findings.findIndex(each => each.key === finding.key),
      }),
    [findings]
  );
  return { step, goTo };
}

/** The slim bar under the count while the author fixes things. */
function FixBar({
  step,
  onStep,
  onAll,
  onClose,
}: {
  step: FixStep;
  /** Go to the finding before (`-1`) or after (`1`), where there is one. */
  onStep: ((direction: -1 | 1) => void) | undefined;
  onAll: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const clear = step.kind === "clear";
  return (
    <div
      role="group"
      aria-label="Fixing page checks"
      className="nx-page-checks-bar"
      data-clear={clear ? "" : undefined}
      // Escape from inside the bar closes it; elsewhere it stays the
      // editor's key.
      onKeyDown={event => {
        if (event.key === "Escape") onClose();
      }}
    >
      <span className="nx-page-checks-bar__where" role="status">
        {clear ? (
          <Check aria-hidden="true" className="nx-page-checks-bar__tick" />
        ) : null}
        {fixStepWords(step)}
      </span>
      {/* A check whose fix is in another editor (a header's block): the
          way there, beside where the author is, as the list offers it. */}
      {step.kind === "at" && step.finding.opens !== undefined ? (
        <a
          className="nx-page-checks-bar__open"
          href={step.finding.opens.href}
          target="_blank"
          rel="noopener noreferrer"
          // The words it draws first, as said; what is wrong after them, and
          // where it goes last, in parentheses: said, and not drawn.
          aria-label={`${step.finding.opens.text}: ${step.finding.what} (${step.finding.opens.name})`}
        >
          {step.finding.opens.text}
          <ExternalLink aria-hidden="true" />
        </a>
      ) : null}
      {clear ? null : (
        <>
          <span className="nx-page-checks-bar__steps">
            <button
              type="button"
              className="nx-page-checks-bar__step"
              aria-label="Previous check"
              title="Previous check"
              disabled={onStep === undefined || !canStep(step, -1)}
              onClick={() => onStep?.(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <button
              type="button"
              className="nx-page-checks-bar__step"
              aria-label="Next check"
              title="Next check"
              disabled={onStep === undefined || !canStep(step, 1)}
              onClick={() => onStep?.(1)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </span>
          <button
            type="button"
            className="nx-page-checks-bar__all"
            onClick={onAll}
          >
            All checks
          </button>
        </>
      )}
      <button
        type="button"
        className="nx-page-checks-bar__step"
        aria-label="Close"
        title="Close"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </button>
    </div>
  );
}

/** Whether Previous (`-1`) or Next (`1`) has somewhere to go. */
function canStep(step: FixStep, direction: -1 | 1): boolean {
  if (step.kind === "clear") return false;
  if (step.kind === "at") {
    const to = step.index + direction;
    return to >= 0 && to < step.total;
  }
  return direction === 1 ? step.next < step.total : step.next > 0;
}

/**
 * A fix on one of the page's blocks: the canvas brought into view where the
 * editor shows something else in its place, then the block selected and
 * revealed, with the setting that fixes it opened in the inspector.
 */
function fixBlock(
  { nodeId, fix: setting }: PageFinding,
  {
    editor,
    canvas,
    showInspector,
    onShowCanvas,
  }: {
    editor: PageChecksChipProps["editor"];
    canvas: HTMLElement | null;
    showInspector: (() => void) | null | undefined;
    onShowCanvas: (() => void) | undefined;
  }
): void {
  if (nodeId === undefined) return;
  // The block is on the canvas, which may not be the view on screen.
  onShowCanvas?.();
  if (setting === undefined) editor.select(nodeId);
  else {
    showInspector?.();
    editor.askSetting?.(nodeId, setting);
  }
  if (canvas !== null) revealNode(canvas, nodeId);
}

/** The count beside Publish, the list it opens, and the bar while fixing. */
export function PageChecksChip({
  editor,
  canvas,
  checks = CORE_PAGE_CHECKS,
  blocks,
  regions,
  definitions,
  tokens,
  namedClasses,
  onOpenSettingsTab,
  facts,
  onShowField,
  onShowCanvas,
}: PageChecksChipProps): React.JSX.Element {
  // Checked a moment after each edit rather than inside it. The count only
  // informs, and Save and Publish read nothing of it, while running every
  // check over a large page delayed each keystroke reaching the canvas.
  // Every edit is still checked; keys typed in quick succession together.
  const document = React.useDeferredValue(editor.document);
  const report = React.useMemo(
    () =>
      runPageChecks(
        {
          document,
          ...(blocks === undefined ? {} : { blocks }),
          ...(regions === undefined ? {} : { regions }),
          ...(definitions === undefined ? {} : { definitions }),
          ...(tokens === undefined ? {} : { tokens }),
          ...(namedClasses === undefined ? {} : { namedClasses }),
          ...(facts === undefined ? {} : { facts }),
        },
        checks
      ),
    [
      document,
      blocks,
      regions,
      definitions,
      tokens,
      namedClasses,
      facts,
      checks,
    ]
  );
  const { findings } = report;
  const [opened, setOpened] = React.useState<Opened>("closed");
  const close = React.useCallback(() => setOpened("closed"), []);
  const { step, goTo } = useFixWalk(findings, opened, close);
  // The fix opens in the inspector, shown first where the author hid it.
  const showInspector = React.useContext(ShowInspectorContext);
  // Going to a fix from the list moves the cursor to the inspector: the list
  // closing then must not take it back to the count. Set only on leaving the
  // list, so Previous and Next leave no stale mark for its next close.
  const fixing = React.useRef(false);
  const fix = (finding: PageFinding): void => {
    // A fix in another editor selects nothing here: the bar offers the way
    // there, and no block of the page is left looking like the problem.
    if (finding.opens !== undefined) editor.select(null);
    // A fix in the page's own fields shows the field, where the editor
    // draws the fields (Details).
    else if (finding.field !== undefined) onShowField?.(finding.field);
    // A fix in the document's settings opens them at its tab.
    else if (finding.settingsTab !== undefined) {
      onOpenSettingsTab?.(finding.settingsTab);
    } else {
      fixBlock(finding, { editor, canvas, showInspector, onShowCanvas });
    }
    goTo(finding);
    if (opened === "list") fixing.current = true;
    setOpened("bar");
  };
  const count = findings.length;
  const counts = pageCheckCounts(findings);
  // Whether the editor knows what would hold publishing back, so the control
  // may say nothing does.
  const holdsKnown = facts?.publishHolds !== undefined;
  const name = chipName(counts, holdsKnown);
  return (
    <span className="nx-page-checks-anchor">
      <Popover
        open={opened === "list"}
        onOpenChange={open => setOpened(open ? "list" : "closed")}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className="nx-page-checks-chip"
            data-count={count}
            // Its dot in the danger colour while something holds publishing.
            data-holds={counts.holds > 0 ? "" : undefined}
            // Named in full: the word may be set aside in a crowded bar. The
            // name is its tooltip too, so a pointer finds the word it sets
            // aside.
            aria-label={name}
            title={name}
          >
            {count === 0 ? (
              <Check aria-hidden="true" className="nx-page-checks-chip__tick" />
            ) : (
              <span aria-hidden="true" className="nx-page-checks-chip__dot" />
            )}
            {chipWords(count)}
          </button>
        </PopoverTrigger>
        <BuilderPopoverContent
          align="end"
          aria-label="Page checks"
          // Within the screen whatever its size, the list scrolling between
          // its heading and its note.
          className="nx-page-checks-popover flex max-h-[var(--radix-popover-content-available-height)] w-[min(420px,calc(100vw-2rem))] flex-col p-0"
          onCloseAutoFocus={event => {
            if (fixing.current) event.preventDefault();
            fixing.current = false;
          }}
        >
          <PageChecksList
            groups={pageCheckGroups(findings, checks, report.notes)}
            notRun={report.notRun}
            onFix={fix}
            holdsKnown={holdsKnown}
          />
        </BuilderPopoverContent>
      </Popover>
      {opened === "bar" && step !== undefined ? (
        <FixBar
          step={step}
          onStep={direction => {
            const to = fixNeighbour(findings, step, direction);
            if (to !== undefined) fix(to);
          }}
          onAll={() => setOpened("list")}
          onClose={close}
        />
      ) : null}
    </span>
  );
}
