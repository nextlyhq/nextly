"use client";

/**
 * The environment mark as drawn, on every page, for every signed-in person:
 *
 * - **The strip** (`EnvironmentStripView`): across the top of the window,
 *   above the rail and the top bar, on local (blue) and staging (amber), with
 *   the environment's name in its colour, the site's own label beside it, and
 *   the site's address at the right. A held site's strip is red, whatever its
 *   environment, with "HELD" in words.
 * - **The Live label** (`EnvironmentBarLabelView`): on production, a calm
 *   label at the left of the top bar, with no strip and no colour.
 *
 * Each is a button that opens the mark's details. The name is always in
 * words, so the colour never carries the meaning alone.
 *
 * Its own module, fetched by `EnvironmentMark.tsx` once the answer has come:
 * the shell every page shares keeps only the question. The details and the
 * popover they open in (`EnvironmentDetails.tsx`) are fetched when the mark is
 * first pressed, and asked for ahead when the pointer or focus reaches it.
 *
 * @module components/features/environments/EnvironmentMarkView
 */

import type React from "react";
import { useEffect, useId, useRef, useState, type ComponentType } from "react";

import { ChevronDown } from "@admin/components/icons";
import { rememberLayout } from "@admin/lib/device-memory/device-memory";
import { retryableModule } from "@admin/lib/retryable-module";
import { cn } from "@admin/lib/utils";

import {
  markColour,
  parseEnvironmentMark,
  showsBarLabel,
  showsStrip,
  type EnvironmentMark,
} from "./environment-mark-model";
import { markName } from "./environment-mark-words";
import type { EnvironmentDetailsPopoverProps } from "./EnvironmentDetails";
import { HeldBanner } from "./HeldBanner";
import { HeldTag } from "./HeldTag";
import { BAR_LABEL_PART } from "./useHeldSite";

/** The mark, and the answer it was read from: its details read the rest. */
interface MarkAnswer {
  mark: EnvironmentMark;
  answer: Record<string, unknown>;
}

/** The details' own code, fetched when the mark is first opened. */
const environmentDetails = retryableModule(() =>
  import("./EnvironmentDetails").then(m => m.EnvironmentDetailsPopover)
);

/**
 * The strip's colours: its environment's, or the danger red while held. Its
 * button shows the pointer with a ring in the strip's own ink rather
 * than a fill, so every word on the strip keeps its contrast hovered.
 */
const STRIP_COLOURS = {
  local: {
    strip: "border-environment-local bg-environment-local-surface",
    ink: "text-environment-local",
    dot: "bg-environment-local",
    hover: "hover:ring-1 hover:ring-environment-local hover:ring-inset",
  },
  staging: {
    strip: "border-environment-staging bg-environment-staging-surface",
    ink: "text-environment-staging",
    dot: "bg-environment-staging",
    hover: "hover:ring-1 hover:ring-environment-staging hover:ring-inset",
  },
  held: {
    strip: "border-danger-solid bg-danger-surface",
    ink: "text-danger-text",
    dot: "bg-danger-text",
    hover: "hover:ring-1 hover:ring-danger-solid hover:ring-inset",
  },
} as const;

/**
 * Which colours the strip takes: held's red first, else its environment's.
 * A strip without an environment colour is drawn only while held.
 */
function stripColours(
  mark: EnvironmentMark
): (typeof STRIP_COLOURS)[keyof typeof STRIP_COLOURS] {
  const colour = markColour(mark.environment);
  return mark.held || colour === "plain"
    ? STRIP_COLOURS.held
    : STRIP_COLOURS[colour];
}

/** The address the admin is open on, as the strip shows it. */
function siteHost(): string {
  return typeof window === "undefined" ? "" : window.location.host;
}

/**
 * The name of the mark's button: the words it shows, in the order shown, with
 * "Environment:" before them and "Open details" after for a screen reader
 * alone. It holds the visible words whole (WCAG 2.5.3), so a person who speaks
 * what they see reaches the button. Given as one string: each word is a flex
 * item of its own, which a browser reads apart, the full stop after the last
 * one included.
 */
function buttonName(...words: (string | false | null)[]): string {
  return `Environment: ${words.filter(Boolean).join(" ")}. Open details`;
}

/** What the mark's button takes to open its details. */
interface MarkTrigger {
  ref: React.RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  onPointerEnter: () => void;
  onFocus: () => void;
  "aria-expanded": boolean;
  "aria-haspopup": "dialog";
  /** The open details, which exist in the page only while they are open. */
  "aria-controls": string | undefined;
}

/**
 * The mark's button and its details: the button is drawn here, and the
 * details, with the popover they open in, once their code has arrived. A
 * fetch that fails is said in the console, and tried again the next time the
 * mark is pressed.
 */
function MarkDetails({
  marked,
  anchor,
  children,
}: {
  marked: MarkAnswer;
  anchor: React.RefObject<HTMLButtonElement | null>;
  children: (trigger: MarkTrigger) => React.ReactElement;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  // A component held in state, so its setter takes it through a function.
  const [Popover, setPopover] =
    useState<ComponentType<EnvironmentDetailsPopoverProps> | null>(() =>
      environmentDetails.loaded()
    );
  const toggle = () => {
    if (open || Popover !== null) {
      setOpen(!open);
      return;
    }
    environmentDetails.load().then(
      loaded => {
        setPopover(() => loaded);
        setOpen(true);
      },
      (error: unknown) => {
        console.error(
          "[admin] The environment's details could not be loaded:",
          error
        );
      }
    );
  };
  const shown = open && Popover !== null;
  return (
    <>
      {children({
        ref: anchor,
        onClick: toggle,
        onPointerEnter: environmentDetails.preload,
        onFocus: environmentDetails.preload,
        "aria-expanded": shown,
        "aria-haspopup": "dialog",
        "aria-controls": shown ? detailsId : undefined,
      })}
      {Popover !== null && (
        <Popover
          id={detailsId}
          anchor={anchor}
          open={open}
          onOpenChange={setOpen}
          mark={marked.mark}
          answer={marked.answer}
        />
      )}
    </>
  );
}

/**
 * The strip, across the top of the window, as drawn from the held route's
 * answer: local and staging in their colour, any held site in red; nothing
 * on production, or from an answer it can't read.
 */
function EnvironmentStripView({
  answer,
}: {
  answer: Record<string, unknown>;
}): React.JSX.Element | null {
  const anchor = useRef<HTMLButtonElement | null>(null);
  const mark = parseEnvironmentMark(answer);
  if (mark === null || !showsStrip(mark)) return null;
  const marked = { mark, answer };
  const colours = stripColours(mark);
  return (
    <div
      data-environment-strip={mark.held ? "held" : markColour(mark.environment)}
      className={cn(
        "relative z-[9] flex h-7 flex-none items-center gap-2.5 overflow-hidden border-b-2 px-4 text-[12.5px] whitespace-nowrap",
        colours.strip
      )}
    >
      <MarkDetails marked={marked} anchor={anchor}>
        {trigger => (
          <button
            type="button"
            {...trigger}
            aria-label={buttonName(
              markName(mark),
              mark.label !== null && `· ${mark.label}`,
              mark.held && "HELD"
            )}
            className={cn(
              "-ml-1 inline-flex min-w-0 cursor-pointer items-center gap-2 rounded px-1 py-0.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
              colours.hover
            )}
          >
            <i
              aria-hidden="true"
              className={cn("size-[7px] flex-none rounded-full", colours.dot)}
            />
            <span className={cn("font-semibold", colours.ink)}>
              {markName(mark)}
            </span>
            {mark.label !== null && (
              <>
                {" "}
                <span
                  title={mark.label}
                  className="max-w-[24ch] truncate font-medium text-foreground max-lg:max-w-[14ch]"
                >
                  · {mark.label}
                </span>
              </>
            )}
            {mark.held && (
              <>
                {" "}
                <HeldTag />
              </>
            )}
            <ChevronDown
              aria-hidden="true"
              className="size-3 flex-none text-muted-foreground"
            />
          </button>
        )}
      </MarkDetails>
      <span className="ml-auto font-mono text-[11.5px] text-muted-foreground max-lg:hidden">
        {siteHost()}
      </span>
    </div>
  );
}

/**
 * The calm label at the left of the top bar, as drawn from the held route's
 * answer: on production, and where the site has no environment; nothing
 * elsewhere, or from an answer it can't read.
 */
function EnvironmentBarLabelView({
  answer,
}: {
  answer: Record<string, unknown>;
}): React.JSX.Element | null {
  const anchor = useRef<HTMLButtonElement | null>(null);
  const mark = parseEnvironmentMark(answer);
  // After every draw, as the label is as wide as its words: the same size
  // again writes nothing. One in a hidden bar has no width, which says nothing.
  useEffect(() => {
    const width = anchor.current?.getBoundingClientRect().width ?? 0;
    if (anchor.current !== null && width === 0) return;
    rememberLayout(BAR_LABEL_PART, Math.round(width));
  });
  if (mark === null || !showsBarLabel(mark)) return null;
  const marked = { mark, answer };
  return (
    <MarkDetails marked={marked} anchor={anchor}>
      {trigger => (
        <button
          type="button"
          {...trigger}
          aria-label={buttonName(
            markName(mark),
            mark.label,
            mark.held && "HELD"
          )}
          data-environment-label=""
          className="inline-flex h-[26px] max-w-full min-w-0 flex-none cursor-pointer items-center gap-[7px] rounded-md border border-border bg-card px-[9px] text-[12.5px] font-semibold whitespace-nowrap text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <span>{markName(mark)}</span>
          {mark.label !== null && (
            <>
              {" "}
              <span
                title={mark.label}
                className="max-w-[16ch] truncate border-l border-border pl-[7px] font-medium text-muted-foreground"
              >
                {mark.label}
              </span>
            </>
          )}
          {mark.held && (
            <>
              {" "}
              <HeldTag />
            </>
          )}
          <ChevronDown
            aria-hidden="true"
            className="-ml-0.5 size-3 flex-none text-muted-foreground"
          />
        </button>
      )}
    </MarkDetails>
  );
}

/**
 * The mark in its place, from the held route's answer: the strip and the
 * held banner under it (`place="strip"`), or the top bar's label
 * (`place="bar"`); each draws nothing where its place has nothing to show.
 */
export function EnvironmentMarkView({
  place,
  answer,
}: {
  place: "strip" | "bar";
  answer: Record<string, unknown>;
}): React.JSX.Element | null {
  return place === "strip" ? (
    <>
      <EnvironmentStripView answer={answer} />
      {/* The held banner, under the strip: mounted here, with the strip, so
          the shell every page shares holds one mount for both. It reads the
          answer the strip asked for, and fetches its own code only once the
          site is held. */}
      <HeldBanner asked={false} />
    </>
  ) : (
    <EnvironmentBarLabelView answer={answer} />
  );
}
