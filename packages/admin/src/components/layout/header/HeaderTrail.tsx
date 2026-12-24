"use client";

/**
 * The trail the top bar draws in its left slot: where the page on screen sits,
 * and the way back from it.
 *
 * The page that knows where it sits is the one that says so, for as long as it
 * is mounted, and the top bar draws whatever was said last. That is the same
 * mount-scoped shape chrome suppression uses: a route list in the top bar would
 * be a second answer to "which document is open", and it could not follow a
 * title as it is typed.
 *
 * @module components/layout/header/HeaderTrail
 */

import type { JSX, ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { ChevronLeft } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { useMediaQuery } from "@admin/hooks/useMediaQuery";
import { cn } from "@admin/lib/utils";

import { useMountRegistry } from "../lib/mount-registry";

import { UNFOLDED_BAR_ONLY } from "./bar-fold";

/**
 * One step of the trail above the page on screen: a link to its page, or its
 * name alone where it opens nothing for the reader.
 */
export interface HeaderTrailStep {
  label: string;
  href?: string;
  /** It opens the menu on its Content panel: a trail's Content step. */
  opensMenu?: boolean;
}

/**
 * Where the page on screen sits, outermost step first.
 *
 * The LAST step is the list the page belongs to. On a narrow bar it is the only
 * step drawn, as the way back, so it is the one link to that list at every
 * width rather than a second back link beside it.
 */
export interface HeaderTrailValue {
  steps: readonly HeaderTrailStep[];
  /** What the page on screen is called. Drawn last, and not a link. */
  current: string;
  /**
   * Whether the page on screen is laid out for a phone by its own width (an
   * open document's editor, under 600px wide, `document-panel-mode`): the
   * trail is then the way back alone, its chevron, whatever the bar's width,
   * so it folds with the editor's other phone folds rather than apart from
   * them, as when a preview pane narrows the editor on a wide screen.
   */
  compact?: boolean;
}

interface HeaderTrailContextValue {
  trail: HeaderTrailValue | null;
  register: (trail: HeaderTrailValue) => () => void;
  /** What opens the menu drawer, where the bar offers one. */
  openMenu: (() => void) | undefined;
  /** The bar says what opens the menu drawer, for as long as it is mounted. */
  setOpenMenu: (open: (() => void) | undefined) => void;
}

/**
 * Defaults to no trail and registrations that do nothing, so an editor rendered
 * outside the dashboard (a test, a modal host) calls the hook harmlessly.
 */
const HeaderTrailContext = createContext<HeaderTrailContextValue>({
  trail: null,
  register: () => () => {},
  openMenu: undefined,
  setOpenMenu: () => {},
});

/**
 * Holds the trails mounted pages have registered. Above both the top bar and
 * the page, because the page that registers is the bar's sibling, and state has
 * to be lifted past both to be written by one and read by the other.
 */
export function HeaderTrailProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const { entries, register } = useMountRegistry<HeaderTrailValue>();
  // The most recent registration wins: a page that opens over another (an
  // editor routed from a list that also set one) is the one on screen.
  const trail = entries.at(-1) ?? null;
  // Held here, above both the bar that knows how to open the menu and the
  // pages whose trail offers it as the way back.
  const [openMenu, setOpener] = useState<(() => void) | undefined>();
  // Stable, so a bar registering through it does not re-register each render.
  // A function is stored as itself, not called as a state updater.
  const setOpenMenu = useCallback(
    (open: (() => void) | undefined) => setOpener(() => open),
    []
  );
  const value = useMemo(
    () => ({ trail, register, openMenu, setOpenMenu }),
    [trail, register, openMenu, setOpenMenu]
  );
  return (
    <HeaderTrailContext.Provider value={value}>
      {children}
    </HeaderTrailContext.Provider>
  );
}

/**
 * A layout effect on the client, so the trail is in the bar on the first paint
 * rather than one frame after it; a passive one where there is no DOM.
 */
const useRegistrationEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Show this trail in the top bar for as long as the caller is mounted.
 *
 * Keyed by its content, so a caller building a fresh object each render does
 * not re-register on every render, and one whose title changed does.
 */
export function useHeaderTrail(trail: HeaderTrailValue): void {
  const { register } = useContext(HeaderTrailContext);
  const key = JSON.stringify(trail);
  useRegistrationEffect(() => {
    return register(JSON.parse(key) as HeaderTrailValue);
  }, [key, register]);
}

/**
 * Opens the navigation drawer: on the panel of the page's own section, or on
 * the Content panel where asked (`"content"`).
 */
export type MenuOpener = (on?: "content") => void;

/**
 * The bar says what opens the menu drawer: a trail with no step that has a
 * page of its own offers it as its way back on a narrow bar, opening it on
 * the Content panel, the place that way back leads to.
 */
export function useMenuOpener(open: MenuOpener | undefined): void {
  const { setOpenMenu } = useContext(HeaderTrailContext);
  // The latest of what the bar was given, read when the menu is opened: a
  // caller passing a fresh function each render registers once, not each time.
  const latest = useRef(open);
  latest.current = open;
  const offered = open !== undefined;
  useRegistrationEffect(() => {
    if (!offered) return undefined;
    setOpenMenu(() => latest.current?.("content"));
    return () => setOpenMenu(undefined);
  }, [offered, setOpenMenu]);
}

/**
 * Widths at which the bar keeps only the way back. Measured on the bar itself
 * (`@container/topbar`, declared by the top bar), so a sidebar narrowing it
 * counts as much as a narrow window. 37.5rem is 600px.
 */
const NARROW_HIDDEN = "@max-[37.5rem]/topbar:hidden";
const NARROW_SHOWN = "hidden @max-[37.5rem]/topbar:inline";

/**
 * What steps aside on a narrow trail: by the bar's own width for any page,
 * and at every width for a page laid out for a phone, whose way back is then
 * its chevron alone.
 */
function compactClasses(compact: boolean): {
  hidden: string;
  shown: string;
  label: string | undefined;
} {
  return compact
    ? { hidden: "hidden", shown: "inline", label: "sr-only" }
    : { hidden: NARROW_HIDDEN, shown: NARROW_SHOWN, label: undefined };
}

/**
 * The registered trail, or nothing where no page registered one.
 */
export function HeaderTrail(): JSX.Element | null {
  const { trail } = useContext(HeaderTrailContext);
  if (trail === null) return null;
  return (
    <BarTrail
      steps={trail.steps}
      current={trail.current}
      compact={trail.compact === true}
    />
  );
}

/**
 * One step of a trail drawn in the bar: a link to its page, a button that
 * goes there, or a plain label where it has no page of its own.
 */
export interface BarTrailStep {
  label: ReactNode;
  href?: string;
  onClick?: () => void;
  /** It opens the menu on its Content panel: a trail's Content step. */
  opensMenu?: boolean;
}

/** Whether a step goes somewhere when chosen: a page of its own. */
function goesSomewhere(step: BarTrailStep): boolean {
  return step.href !== undefined || step.onClick !== undefined;
}

/**
 * Which step is the way back on a narrow bar: the nearest one with a page of
 * its own, else the step that opens the menu, where the bar can open it;
 * `-1` where there is none, and the page's name stays.
 */
function wayBackOf(
  steps: readonly BarTrailStep[],
  canOpenMenu: boolean
): { index: number; opensMenu: boolean } {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    if (goesSomewhere(steps[index])) return { index, opensMenu: false };
  }
  const menu = canOpenMenu ? steps.findIndex(step => step.opensMenu) : -1;
  return { index: menu, opensMenu: menu !== -1 };
}

/**
 * Whether the window is wide enough for the rail and its panel to be on
 * screen: Tailwind's `lg`, where the layout stops putting them in a drawer and
 * hides the bar's menu button. There the Content panel is already in view, so
 * Content stays plain text, however narrow the bar, rather than opening a
 * second copy of that navigation over it.
 */
const SIDEBAR_ON_SCREEN_QUERY = "(min-width: 1024px)";

/** Shown on a narrow bar only, laid out as a row. */
const NARROW_SHOWN_ROW = "hidden @max-[37.5rem]/topbar:inline-flex";

/**
 * The way back's size. A collection's label has no length limit, so the way
 * back may shrink and truncate rather than run into the controls on the
 * right. On a wide bar it gives way only after the current page, which is the
 * one cut short (a hundredth of the title's shrink), and never below its own
 * link's 24px floor and "/" (`min-w-12`): with no floor it shrank below them,
 * and they were drawn over the title. Below 600px of bar it is the trail's
 * only item and may shrink fully; a phone's compact trail is that one item at
 * every width.
 */
const BACK_STEP_WIDE =
  "min-w-12 shrink-[0.01] @max-[37.5rem]/topbar:min-w-0 @max-[37.5rem]/topbar:shrink";
const BACK_STEP_COMPACT = "min-w-0";

/**
 * The outer steps' sizes. The current page is what the trail is for, so it
 * keeps a floor (`CURRENT_STEP`) and the steps before it give way first, in
 * order: a Content menu group, whose name has no length limit, held to 10rem
 * and the first to shrink (its whole name a tooltip); then the way back, at a
 * hundredth of that (`BACK_STEP_WIDE`); then Content, short, at a thousandth.
 * Each keeps a floor that holds a few letters, so none is drawn over the next.
 * A name no longer than the floor holds (`SHORT_LABEL`) is never cut short,
 * so it keeps its own width and no floor: a floor wider than "AI" would pad
 * the step with blank space after its "/".
 */
const GROUP_STEP = "min-w-12 max-w-40 shrink";
const CONTENT_STEP = "min-w-12 shrink-[0.001]";
const SHORT_STEP = "shrink-0";

/** The longest name, in characters, the 3rem floor holds whole at the trail's 13px. */
const SHORT_LABEL = 6;
const CURRENT_STEP = "min-w-16";

/** An outer step's size: Content's, or a group's (`GROUP_STEP`). */
function outerStepClass(step: BarTrailStep): string {
  if (step.opensMenu === true) return CONTENT_STEP;
  const text = labelText(step);
  return text !== undefined && text.length <= SHORT_LABEL
    ? SHORT_STEP
    : GROUP_STEP;
}

/** A step's label as text, for a tooltip, where it is text. */
function labelText(step: BarTrailStep): string | undefined {
  return typeof step.label === "string" ? step.label : undefined;
}

/**
 * A step's link or button classes: at least 24px each way, WCAG 2.2's
 * smallest target, also as the chevron alone on a phone.
 */
const STEP_CLASS =
  "inline-flex min-h-6 min-w-6 items-center gap-1 whitespace-nowrap underline-offset-2 transition-colors hover:text-foreground hover:underline";

/** A step drawn as plain text, kept on one line. */
const PLAIN_STEP_CLASS =
  "inline-flex min-w-0 items-center gap-1 whitespace-nowrap";

/**
 * How a step is drawn: plain text; the Content step that opens the menu on a
 * narrow bar (plain text on a wide one); a link to its page; or a button that
 * runs its action. Where the panel is on screen (`sidebarOnScreen`), Content
 * stays plain text at every bar width.
 */
type TrailStepForm = "plain" | "menu" | "link" | "action";

function trailStepForm(
  step: BarTrailStep,
  isBack: boolean,
  backOpensMenu: boolean,
  sidebarOnScreen: boolean
): TrailStepForm {
  if (backOpensMenu && isBack) return sidebarOnScreen ? "plain" : "menu";
  if (step.href !== undefined) return "link";
  if (step.onClick !== undefined) return "action";
  return "plain";
}

/** A step's words, after the narrow bar's chevron where it has one. */
function TrailStepLabel({
  label,
  chevronClass,
  words,
}: {
  label: ReactNode;
  /** The chevron's classes, or no chevron. */
  chevronClass?: string;
  words?: string;
}): JSX.Element {
  return (
    <>
      {chevronClass !== undefined ? (
        <ChevronLeft
          className={cn("h-3.5 w-3.5 shrink-0", chevronClass)}
          aria-hidden="true"
        />
      ) : null}
      <span className={cn("truncate", words)}>{label}</span>
    </>
  );
}

/** One step of the trail, drawn in its form (`trailStepForm`). */
function TrailStep({
  step,
  isBack,
  form,
  openMenu,
  narrow,
  shownRow,
}: {
  step: BarTrailStep;
  isBack: boolean;
  form: TrailStepForm;
  openMenu: (() => void) | undefined;
  narrow: ReturnType<typeof compactClasses>;
  shownRow: string;
}): JSX.Element {
  // The whole label for a pointer, where the way back's or a group's is cut short.
  const whole = labelText(step);
  const title = isBack ? whole : undefined;
  // The way back carries the narrow bar's chevron and its words' classes.
  const backLabel = (
    <TrailStepLabel
      label={step.label}
      {...(isBack ? { chevronClass: narrow.shown, words: narrow.label } : {})}
    />
  );
  switch (form) {
    case "menu":
      return (
        <>
          {/* Plain text on a wide bar: Content has no page. */}
          <span className={cn(PLAIN_STEP_CLASS, narrow.hidden)}>
            <TrailStepLabel label={step.label} />
          </span>
          {/* On a narrow bar, the way back: the menu, on Content. */}
          <button
            type="button"
            onClick={openMenu}
            className={cn(STEP_CLASS, "cursor-pointer", shownRow)}
            title={title}
          >
            <ChevronLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className={cn("truncate", narrow.label)}>{step.label}</span>
          </button>
        </>
      );
    case "link":
      return (
        <Link href={step.href ?? ""} className={STEP_CLASS} title={title}>
          {backLabel}
        </Link>
      );
    case "action":
      return (
        <button
          type="button"
          onClick={step.onClick}
          className={cn(STEP_CLASS, "cursor-pointer")}
          title={title}
        >
          {backLabel}
        </button>
      );
    case "plain":
      return (
        <span className={PLAIN_STEP_CLASS} title={whole}>
          <TrailStepLabel label={step.label} />
        </span>
      );
  }
}

/**
 * The trail as the bar draws it, for every page: the editors' registered
 * trail and the breadcrumb a list or form page draws into the bar.
 *
 * On a narrow bar every step but the way back, the separators and the
 * current page step aside, and a chevron appears before the way back: the
 * nearest step with a page of its own, so the same link reads as "< Blog
 * posts". Where no step has a page (a list, a Single), the way back is the
 * Content step, a button there that opens the menu on its Content panel,
 * while on a wide bar Content stays plain text. A trail with no way back keeps
 * its current page at every width.
 */
export function BarTrail({
  steps,
  current,
  compact = false,
}: {
  steps: readonly BarTrailStep[];
  current: ReactNode;
  /**
   * The page is laid out for a phone (`HeaderTrailValue.compact`): the way
   * back alone, its chevron, its words kept for assistive technology, so the
   * bar has room for the page's controls beside it.
   */
  compact?: boolean;
}): JSX.Element {
  const { openMenu } = useContext(HeaderTrailContext);
  const sidebarOnScreen = useMediaQuery(SIDEBAR_ON_SCREEN_QUERY);
  const back = wayBackOf(steps, openMenu !== undefined);
  const narrow = compactClasses(compact);
  const shownRow = compact ? "inline-flex" : NARROW_SHOWN_ROW;
  const backStep = compact ? BACK_STEP_COMPACT : BACK_STEP_WIDE;
  return (
    // Never drawn past its own box: what the trail cannot fit is cut at its
    // edge rather than drawn over what sits beside it in the bar (a
    // document's language, its status). Sideways only, so a focused step's
    // ring above and below it still shows.
    <nav aria-label="Breadcrumb" className="min-w-0 overflow-x-clip">
      <ol className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
        {steps.map((step, index) => {
          const isBack = index === back.index;
          return (
            <li
              key={index}
              className={cn(
                "flex items-center gap-1.5",
                // The way back's size (`backStep`); the outer steps are short
                // and keep theirs.
                isBack ? backStep : outerStepClass(step),
                !isBack && narrow.hidden,
                // Where the bar folds for a document's controls, the trail has
                // under a third of the room: the steps before the way back
                // step aside, so the way back and the page's name have the
                // room to show, cut short with their whole text a tooltip. The
                // steps after it stay: they say where the page sits (Settings
                // / AI / Models).
                back.index !== -1 && index < back.index && UNFOLDED_BAR_ONLY
              )}
            >
              <TrailStep
                step={step}
                isBack={isBack}
                form={trailStepForm(
                  step,
                  isBack,
                  back.opensMenu,
                  sidebarOnScreen
                )}
                openMenu={openMenu}
                narrow={narrow}
                shownRow={shownRow}
              />
              {/* The muted token at full strength: faded, it falls below the
                  contrast the admin holds every text colour to. */}
              <span
                aria-hidden="true"
                className={cn("shrink-0 text-muted-foreground", narrow.hidden)}
              >
                /
              </span>
            </li>
          );
        })}
        <li className={cn(CURRENT_STEP, back.index !== -1 && narrow.hidden)}>
          <span
            aria-current="page"
            className="block truncate font-medium text-foreground"
            // Cut short on a narrow bar, so a pointer gets the whole text too.
            title={typeof current === "string" ? current : undefined}
          >
            {current}
          </span>
        </li>
      </ol>
    </nav>
  );
}
