"use client";

/**
 * A place's tabs: the page's own content, and every tab contributed there.
 *
 * With no tab delivered the page's content is drawn as it is, with no strip,
 * so a page that has no tabs today is unchanged. With one, the content is the
 * first tab, under the page's own label, and each contributed tab follows in
 * the order delivered, its component behind its own boundary.
 *
 * The page's content keeps one place in the tree whether a tab is delivered
 * or not, and is only hidden, never unmounted, while a plugin's tab is shown:
 * it holds the page's form, so tabs arriving with the admin metadata, a tab
 * being shown, or the last tab going away must all keep what was typed, and
 * the page's own Save button must still find its form. `Activity` hides it
 * without a wrapper, so a page with no tab has the same DOM as before.
 *
 * A contributed tab's panel is mounted with the page and stays mounted while
 * another tab is shown, only hidden, so its own state survives a switch and
 * it can keep the count beside its label (`setBadge`) current while closed.
 * It is hidden with the panel's `hidden` attribute rather than `Activity`,
 * which would stop its effects, and with them the count.
 *
 * A page whose content draws something outside the column through a portal
 * that must stay on screen whichever tab is open — a past version's
 * comparison bar, above the column — keeps the content rendered instead
 * (`contentStaysRendered`): `Activity` would hide the portal's content too.
 * The page then hides its content itself, by whether it is shown
 * (`usePlaceContentShown`), and what it draws outside can bring the content
 * back (`useShowPlaceContent`): a move to a change from that bar lands in
 * the content.
 *
 * Where the page knows better what a count should say — while it shows
 * something a tab does not read, such as a past version — it decides the
 * badges itself, with `counts` and `contentCount`: its answer names the
 * badge a tab shows, or none, over whatever the tab set itself.
 *
 * A tab that applies to some of the place's documents only may leave itself
 * out of the strip (`setLeftOut`); its panel stays mounted, hidden.
 *
 * Which tab is open is the strip's own until a page takes it over with
 * `openTab` and `onOpenTabChange`, as the edit pages do to keep it in the
 * address. A shown tab that is no longer delivered gives the content back.
 * Nothing contributed is drawn while the page's context is `null`.
 *
 * @module components/shared/target-slot/PlaceTabs
 */
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nextlyhq/ui";
import type { AdminPlaceId } from "nextly/config";
import {
  Activity,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { PluginSlot } from "@admin/components/shared/plugin-slot";
import { useT } from "@admin/lib/i18n/I18nProvider";
import { tabsFittingDocument } from "@admin/lib/plugins/place-entries";
import { cn } from "@admin/lib/utils";

import { IsolatedContribution } from "./IsolatedContribution";
import { PlaceContributionFallback } from "./PlaceContributionFallback";
import type { PlaceContributionProps, PlaceProps } from "./TargetSlot";
import { usePlaceContributions } from "./usePlaceContributions";

/** The value the page's own content takes in the strip; ids always hold a dot. */
const CONTENT_TAB = "content";

/**
 * Whether the page's own content is the tab shown, and how to show it; see
 * `PlaceTabs`. Outside a place's tabs the content is always shown.
 */
const PlaceContentShownContext = createContext<{
  shown: boolean;
  showContent: () => void;
}>({ shown: true, showContent: () => {} });

/**
 * Whether the page's own content is the tab on screen, for content kept
 * rendered while a contributed tab is shown (`contentStaysRendered`), which
 * hides itself by it. True outside a place's tabs.
 */
export function usePlaceContentShown(): boolean {
  return useContext(PlaceContentShownContext).shown;
}

/**
 * Opens the page's own content tab, as choosing it in the strip does, for
 * something the content draws outside the column that acts on the content
 * (a past version's comparison bar moving to a change). Does nothing outside
 * a place's tabs, where the content is always shown.
 */
export function useShowPlaceContent(): () => void {
  return useContext(PlaceContentShownContext).showContent;
}

/** The highest count drawn in full; a larger one reads "99+". */
const LARGEST_DRAWN_COUNT = 99;

/**
 * @experimental A count a contributed tab shows beside its label, such as how
 * many things on the page need attention.
 */
export interface PlaceTabBadge {
  /** The number drawn beside the tab's label: a whole number from zero. */
  count: number;
  /**
   * What the count means, in words, read with the tab's name by a screen
   * reader and shown when the count is pointed at: "3 things to fix".
   */
  label: string;
  /**
   * `"attention"` draws a count above zero in the warning colour, for
   * something the reader should act on; `"neutral"`, the default, in a muted
   * one.
   */
  tone?: "neutral" | "attention";
}

/** What every tab contributed to a place receives. */
export interface PlaceTabProps<P extends AdminPlaceId = AdminPlaceId>
  extends PlaceContributionProps<P> {
  /**
   * Show a count beside the tab's label, or none with `null`. The tab's own
   * count, kept until it is changed or the tab is no longer drawn. The same
   * function for as long as the tab is drawn, so an effect may name it.
   */
  setBadge: (badge: PlaceTabBadge | null) => void;
  /**
   * @experimental Leave this tab out of the row (`true`), or bring it back
   * (`false`), for a tab that applies to some of the place's documents only
   * and learns which as it is drawn. Every tab starts in the row. A tab left
   * out keeps its panel mounted, hidden, so it can bring itself back; one
   * shown as it leaves gives the page its own content back. The same
   * function for as long as the tab is drawn, as `setBadge` is.
   */
  setLeftOut: (leftOut: boolean) => void;
}

export interface PlaceTabsProps<P extends AdminPlaceId> extends PlaceProps<P> {
  /** The page's own content's tab label, in the interface language. */
  contentLabel: string;
  /**
   * Classes for the strip and the contributed tabs' panels, never the page's
   * own content, which keeps its own layout: where the page insets its
   * content, the strip and a plugin's panel line up with it.
   */
  className?: string;
  /**
   * What each contributed tab's component is handed besides `PlaceTabProps`,
   * such as the form an edit page's tab writes through. A record rather than
   * a type parameter: a tab is loaded by its path, so nothing here can check
   * the component against it, and the page that passes it names the exact
   * shape its tabs are promised (`DocumentTabProps` for the edit pages).
   */
  tabProps?: Readonly<Record<string, unknown>>;
  /**
   * The open tab, where the page keeps it: a contributed tab's id, or `null`
   * for the page's own content. One naming a tab not delivered shows the
   * content. Left out, the strip keeps it.
   */
  openTab?: string | null;
  /**
   * On an edit page, the document's top-level field names: a tab that edits
   * fields of the document (`fields`) is drawn only where it has every one of
   * them, and nowhere when this is left out.
   */
  fieldNames?: readonly string[];
  /**
   * Draw the page's own content alone, with no contributed tab, while it
   * shows something a tab does not read, such as a past version of an edit
   * page's document: a tab reads the live document, and would show today's
   * values under the past version's banner.
   */
  withheld?: boolean;
  /**
   * What each contributed tab's badge says, by its id, where the page
   * decides: a key present names the badge, or `null` for none, over
   * whatever the tab itself set with `setBadge`; a tab with no entry here
   * keeps its own. The page decides where it shows something a tab does not
   * read — a past version's changed fields, say — and while its own answer
   * is still being read: then every tab is named `null`, so no tab's own
   * count stands in for one that says nothing true there.
   */
  counts?: Readonly<Record<string, PlaceTabBadge | null>>;
  /**
   * The page's own content tab's badge, decided as `counts` decides a
   * contributed tab's: the badge named, or `null` for none. The content sets
   * no badge of its own, so absent it shows none.
   */
  contentCount?: PlaceTabBadge | null;
  /**
   * What each contributed tab's panel is drawn inside, where the page hands
   * its tabs a different document than its own content shows: a past
   * version's, read only, around the panels alone. The page's own content is
   * never drawn inside it.
   */
  panelFrame?: (panel: ReactNode) => ReactNode;
  /**
   * Keep the page's own content rendered while a contributed tab is shown,
   * rather than behind the hidden boundary, which would hide what it draws
   * elsewhere through a portal too: the page hides it itself then, by
   * `usePlaceContentShown`.
   */
  contentStaysRendered?: boolean;
  /** Told the tab the reader opens, by the same values `openTab` takes. */
  onOpenTabChange?: (tab: string | null) => void;
  /**
   * Told the tab on screen whenever it changes, by the same values, once the
   * change is drawn: also when a shown tab is no longer delivered and the
   * content comes back on its own, which `openTab` does not say.
   */
  onShownTabChange?: (tab: string | null) => void;
  /**
   * Tabs delivered to another place, drawn after this place's own in the same
   * strip, as {@link usePlaceTabs} gives them: a surface that shows this
   * page's content inside its own, with tabs of its own place beside it. One
   * whose id this place already delivers is left out, so a tab is never
   * drawn twice. Each is shown and kept exactly as this place's own are.
   */
  extraTabs?: readonly PlaceTabEntry[];
  children: ReactNode;
}

/** Whether two badges say the same, so an unchanged one sets nothing. */
function sameBadge(
  a: PlaceTabBadge | undefined,
  b: PlaceTabBadge | null
): boolean {
  if (a === undefined || b === null) return a === undefined && b === null;
  return (
    a.count === b.count &&
    a.label === b.label &&
    (a.tone ?? "neutral") === (b.tone ?? "neutral")
  );
}

/**
 * A badge as the strip draws it, or none: a plugin's count is its own code's
 * value, so anything that is not a whole number from zero draws nothing
 * rather than a broken pill.
 */
function drawnBadge(
  badge: PlaceTabBadge | undefined
): PlaceTabBadge | undefined {
  if (badge === undefined) return undefined;
  return Number.isInteger(badge.count) && badge.count >= 0 ? badge : undefined;
}

/**
 * The count as the tab draws it: in full up to 99, then "99+". The tab's
 * name begins with the same words, so it is read from here for both.
 */
function shownCount(count: number, t: ReturnType<typeof useT>): string {
  return count > LARGEST_DRAWN_COUNT
    ? t("nextly.places.tabBadgeOverflow", { count: LARGEST_DRAWN_COUNT })
    : String(count);
}

/**
 * A trigger's name where it shows a count: what it shows, the label and the
 * count, then what the count means ("SEO 3, 3 things to fix"). The one
 * wording for a contributed tab's trigger and the page's own content alike,
 * so both are read the same way.
 */
function accessibleNameOf(
  label: string,
  badge: PlaceTabBadge,
  t: ReturnType<typeof useT>
): string {
  return t("nextly.places.tabWithBadge", {
    tab: label,
    count: shownCount(badge.count, t),
    badge: badge.label,
  });
}

/**
 * One function per tab, the same for as long as the strip is mounted, so a
 * tab may name it in an effect's dependencies without running the effect on
 * every render: each calls `set` (itself the same function throughout) with
 * the tab's id.
 */
function useSetterPerTab<V>(
  set: (id: string, value: V) => void
): (id: string) => (value: V) => void {
  const setters = useRef(new Map<string, (value: V) => void>());
  return useCallback(
    (id: string) => {
      let setter = setters.current.get(id);
      if (setter === undefined) {
        setter = value => set(id, value);
        setters.current.set(id, setter);
      }
      return setter;
    },
    [set]
  );
}

/** Each tab's badge, and the one `setBadge` each tab is handed. */
function useTabBadges(): {
  badges: Readonly<Record<string, PlaceTabBadge>>;
  setterFor: (id: string) => PlaceTabProps["setBadge"];
} {
  const [badges, setBadges] = useState<Record<string, PlaceTabBadge>>({});
  const setterFor = useSetterPerTab<PlaceTabBadge | null>(
    useCallback(
      (id, badge) =>
        setBadges(current => {
          if (sameBadge(current[id], badge)) return current;
          if (badge !== null) return { ...current, [id]: badge };
          return Object.fromEntries(
            Object.entries(current).filter(([key]) => key !== id)
          );
        }),
      []
    )
  );
  return { badges, setterFor };
}

/**
 * The tabs that left themselves out of the row, and the one `setLeftOut`
 * each tab is handed. Kept while a tab's panel is not mounted (a dialog
 * closed around it), so the row does not change when the panel mounts
 * again and says the same.
 */
function useTabsLeftOut(): {
  leftOut: ReadonlySet<string>;
  setterFor: (id: string) => PlaceTabProps["setLeftOut"];
} {
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const setterFor = useSetterPerTab<boolean>(
    useCallback(
      (id, out) =>
        setLeftOut(current => {
          if (current.has(id) === out) return current;
          const next = new Set(current);
          if (out) next.add(id);
          else next.delete(id);
          return next;
        }),
      []
    )
  );
  return { leftOut, setterFor };
}

/**
 * Which tab is shown, and the handler the strip calls when one is chosen.
 *
 * The strip keeps the choice unless the page passes `openTab`. A tab chosen
 * here and no longer delivered is let go of, rather than only not shown:
 * kept, it would take the page away again the moment it came back. That is
 * set while rendering, as React's derived-state pattern allows. A page that
 * keeps the open tab decides that itself: an address naming a tab before the
 * tabs have arrived must still open it once they do.
 */
function useShownTab(
  ids: readonly string[],
  openTab: string | null | undefined,
  onOpenTabChange: ((tab: string | null) => void) | undefined
): { shown: string; choose: (value: string) => void } {
  const [chosen, setChosen] = useState(CONTENT_TAB);
  const controlled = openTab !== undefined;
  if (!controlled && chosen !== CONTENT_TAB && !ids.includes(chosen)) {
    setChosen(CONTENT_TAB);
  }
  const wanted = controlled ? (openTab ?? CONTENT_TAB) : chosen;
  const choose = (value: string) => {
    if (!controlled) setChosen(value);
    onOpenTabChange?.(value === CONTENT_TAB ? null : value);
  };
  return { shown: ids.includes(wanted) ? wanted : CONTENT_TAB, choose };
}

/**
 * The tabs delivered to the place that fit the page, none while the page's
 * context is `null` or the page withholds them:
 * nothing contributed is drawn until the page knows its ids.
 */
function useDeliveredTabs<P extends AdminPlaceId>(
  place: P,
  context: PlaceProps<P>["context"],
  entry: PlaceProps<P>["entry"],
  page: { fieldNames?: readonly string[]; withheld?: boolean | undefined }
) {
  const delivered = usePlaceContributions(place, "tab", { context, entry });
  if (context === null || page.withheld === true) return [];
  return tabsFittingDocument(delivered, page.fieldNames);
}

/**
 * Tells the page the tab on screen each time it changes, after it is drawn,
 * so what the page does with it sees the shown tab's effects already run.
 * The latest callback is used without the report waiting on its identity.
 */
function useShownTabReport(
  shown: string,
  onShownTabChange: ((tab: string | null) => void) | undefined
): void {
  const report = useRef(onShownTabChange);
  report.current = onShownTabChange;
  useEffect(() => {
    report.current?.(shown === CONTENT_TAB ? null : shown);
  }, [shown]);
}

/**
 * @experimental One tab delivered to a place, ready for a page that draws the
 * place's tabs in a row of its own, beside tabs of its own.
 */
export interface PlaceTabEntry {
  /** The contribution's id, which the page's tab state names it by. */
  id: string;
  /** The tab's label, in the plugin's words. */
  label: string;
  /**
   * The trigger's accessible name where the tab shows a count: what it shows,
   * the label and the count, then what the count means ("SEO 3, 3 things to
   * fix"). It begins with what is shown, so a person who names the tab by
   * what they see reaches it. Absent, the trigger's text names it.
   */
  accessibleName?: string;
  /** What the trigger shows: the label, and the count where there is one. */
  trigger: ReactNode;
  /**
   * Whether the tab left itself out of the row (`setLeftOut`): draw no
   * trigger for it, and never show it, but keep its panel mounted, hidden,
   * so it can bring itself back.
   */
  leftOut: boolean;
  /**
   * The tab's body, behind its own boundary. Keep it mounted while another
   * tab is shown, only hidden, so its count stays current and what it holds
   * is kept, as `PlaceTabs` does.
   */
  panel: ReactNode;
}

/** @experimental What {@link usePlaceTabs} reads: `PlaceTabs`' own props. */
export type UsePlaceTabsOptions<P extends AdminPlaceId> = Pick<
  PlaceTabsProps<P>,
  | "place"
  | "context"
  | "entry"
  | "tabProps"
  | "fieldNames"
  | "withheld"
  | "counts"
  | "panelFrame"
>;

/**
 * @experimental The tabs delivered to a place, each with its trigger and its
 * panel, for a page that draws them in its own row rather than under a strip
 * `PlaceTabs` draws: the same tabs, filtered and handed the same props, with
 * the same counts. None while the page's context is `null`.
 */
export function usePlaceTabs<P extends AdminPlaceId>({
  place,
  context,
  entry,
  tabProps,
  fieldNames,
  withheld,
  counts,
  panelFrame,
}: UsePlaceTabsOptions<P>): readonly PlaceTabEntry[] {
  const t = useT();
  const tabs = useDeliveredTabs(place, context, entry, {
    fieldNames,
    withheld,
  });
  const { badges, setterFor } = useTabBadges();
  const out = useTabsLeftOut();
  const handed = handedTo(tabProps, context, entry);
  if (handed === undefined) return [];
  return tabs.map(tab => {
    // The page's decision, where it has made one, wins over the tab's own
    // count: a key naming a badge shows that one, a key holding `null`
    // suppresses even one the tab set itself, and a tab with no entry keeps
    // its own.
    const decided = counts?.[tab.id];
    const badge =
      decided === undefined
        ? drawnBadge(badges[tab.id])
        : drawnBadge(decided ?? undefined);
    return {
      id: tab.id,
      label: tab.label,
      leftOut: out.leftOut.has(tab.id),
      ...(badge === undefined
        ? {}
        : { accessibleName: accessibleNameOf(tab.label, badge, t) }),
      trigger: <PlaceTabTriggerContent label={tab.label} badge={badge} />,
      panel: framed(
        panelFrame,
        <PlaceTabPanelBody<P>
          component={tab.component}
          props={{
            ...handed,
            setBadge: setterFor(tab.id),
            setLeftOut: out.setterFor(tab.id),
          }}
        />
      ),
    };
  });
}

export function PlaceTabs<P extends AdminPlaceId>({
  contentLabel,
  className,
  openTab,
  onOpenTabChange,
  onShownTabChange,
  contentCount,
  contentStaysRendered = false,
  extraTabs,
  children,
  // What decides the tabs themselves, read as `usePlaceTabs` reads it.
  ...tabsOptions
}: PlaceTabsProps<P>): ReactNode {
  const own = usePlaceTabs(tabsOptions);
  const tabs = withExtraTabs(
    own,
    tabsOptions.withheld === true ? undefined : extraTabs
  );
  const { shown, choose } = useShownTab(
    showableIds(tabs),
    openTab,
    onOpenTabChange
  );
  useShownTabReport(shown, onShownTabChange);
  return (
    <>
      {tabs.length === 0 ? null : (
        <PlaceTabStrip
          tabs={tabs}
          shown={shown}
          choose={choose}
          contentLabel={contentLabel}
          contentCount={contentCount}
          className={className}
        />
      )}
      <PlaceContent
        shown={shown === CONTENT_TAB}
        showContent={() => choose(CONTENT_TAB)}
        staysRendered={contentStaysRendered}
      >
        {children}
      </PlaceContent>
    </>
  );
}

/** The ids of the tabs that may be shown: one that left itself out may not. */
function showableIds(tabs: readonly PlaceTabEntry[]): string[] {
  return tabs.flatMap(tab => (tab.leftOut ? [] : [tab.id]));
}

/**
 * The page's own content: hidden behind the boundary while a contributed
 * tab is shown, unless the page keeps it rendered and hides it itself
 * (`contentStaysRendered`), and told whether it is shown and how to show it.
 */
function PlaceContent({
  shown,
  showContent,
  staysRendered,
  children,
}: {
  shown: boolean;
  showContent: () => void;
  staysRendered: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <Activity mode={shown || staysRendered ? "visible" : "hidden"}>
      <PlaceContentShownContext.Provider value={{ shown, showContent }}>
        {children}
      </PlaceContentShownContext.Provider>
    </Activity>
  );
}

/** A panel inside the page's frame for it, or as it is where none is given. */
function framed(
  frame: ((panel: ReactNode) => ReactNode) | undefined,
  panel: ReactNode
): ReactNode {
  return frame === undefined ? panel : frame(panel);
}

/**
 * The place's own tabs, then each extra one whose id they do not already
 * hold: the place's own copy is the one kept. While the page's content is
 * withheld (a past version on screen), no extra tab is drawn either, as none
 * of the place's own is.
 */
function withExtraTabs(
  own: readonly PlaceTabEntry[],
  extra: readonly PlaceTabEntry[] | undefined
): readonly PlaceTabEntry[] {
  if (extra === undefined || extra.length === 0) return own;
  const held = new Set(own.map(tab => tab.id));
  return [...own, ...extra.filter(tab => !held.has(tab.id))];
}

/**
 * What every contributed tab is handed besides its own `setBadge`, or
 * nothing while the page does not know its ids.
 */
function handedTo<P extends AdminPlaceId>(
  tabProps: Readonly<Record<string, unknown>> | undefined,
  context: PlaceProps<P>["context"],
  entry: PlaceProps<P>["entry"]
):
  | (Omit<PlaceTabProps<P>, "setBadge" | "setLeftOut"> &
      Readonly<Record<string, unknown>>)
  | undefined {
  if (context === null) return undefined;
  return { ...tabProps, context, ...(entry === undefined ? {} : { entry }) };
}

/**
 * The strip and each contributed tab's panel, drawn once the page knows its
 * ids and a tab is delivered.
 */
function PlaceTabStrip({
  tabs,
  shown,
  choose,
  contentLabel,
  contentCount,
  className,
}: {
  tabs: readonly PlaceTabEntry[];
  shown: string;
  choose: (value: string) => void;
  contentLabel: string;
  /** The page's own content tab's badge, decided as a contributed tab's is. */
  contentCount: PlaceTabBadge | null | undefined;
  className: string | undefined;
}): ReactNode {
  const t = useT();
  // Drawn as a contributed tab's badge is: a count that is not a whole
  // number from zero shows nothing rather than a broken pill.
  const contentBadge = drawnBadge(contentCount ?? undefined);
  return (
    <Tabs
      value={shown}
      onValueChange={choose}
      {...(className === undefined ? {} : { className })}
    >
      {/* No strip while every tab has left itself out: their panels stay
          mounted below, hidden, so each can bring itself back. */}
      {tabs.every(tab => tab.leftOut) ? null : (
        <TabsList scrollable>
          {/* The page's content is not one of the strip's panels, since
            wrapping it in one would change the page with no tab or remount
            it when a tab arrives, so this tab names no panel. */}
          <TabsTrigger
            value={CONTENT_TAB}
            aria-controls={undefined}
            {...(contentBadge === undefined
              ? {}
              : {
                  "aria-label": accessibleNameOf(contentLabel, contentBadge, t),
                })}
          >
            <PlaceTabTriggerContent label={contentLabel} badge={contentBadge} />
          </TabsTrigger>
          {tabs
            .filter(tab => !tab.leftOut)
            .map(tab => (
              <TabsTrigger
                key={tab.id}
                value={tab.id}
                {...(tab.accessibleName === undefined
                  ? {}
                  : { "aria-label": tab.accessibleName })}
              >
                {tab.trigger}
              </TabsTrigger>
            ))}
        </TabsList>
      )}
      {tabs.map(tab => (
        // Mounted while closed, and hidden by its `hidden` attribute, which a
        // mounted panel otherwise never carries.
        <TabsContent
          key={tab.id}
          value={tab.id}
          forceMount
          hidden={shown !== tab.id}
        >
          {tab.panel}
        </TabsContent>
      ))}
    </Tabs>
  );
}

/** One contributed tab's body: its component behind its own boundary. */
function PlaceTabPanelBody<P extends AdminPlaceId>({
  component,
  props,
}: {
  component: string;
  props: PlaceTabProps<P> & Readonly<Record<string, unknown>>;
}): ReactNode {
  return (
    <PlaceTabBody setBadge={props.setBadge}>
      <IsolatedContribution>
        <PluginSlot<PlaceTabProps<P> & Readonly<Record<string, unknown>>>
          path={component}
          fallback={<PlaceContributionFallback />}
          props={props}
        />
      </IsolatedContribution>
    </PlaceTabBody>
  );
}

/**
 * What a contributed tab's trigger shows: its label, and its count when it
 * has one. The count is drawn for sight and said in words after it, in the
 * tab's name (`accessibleName`), so a screen reader hears "SEO 3, 3 things to
 * fix" rather than "SEO 3". A space parts the label from the count: the
 * trigger lays them out apart either way, but without it the two read as one
 * word ("SEO3"), and the name would no longer begin with what is shown.
 */
function PlaceTabTriggerContent({
  label,
  badge,
}: {
  label: string;
  badge: PlaceTabBadge | undefined;
}): ReactNode {
  const t = useT();
  // The warning colour only while there is something to act on: an
  // alarm-coloured zero asks for attention it does not need.
  const attention = badge?.tone === "attention" && badge.count > 0;
  return (
    <>
      {label}
      {badge === undefined ? null : " "}
      {badge === undefined ? null : (
        <span
          aria-hidden="true"
          title={badge.label}
          data-tab-badge={attention ? "attention" : "neutral"}
          className={cn(
            "ml-2 inline-flex min-w-5 justify-center rounded-full px-1.5 text-xs font-medium tabular-nums leading-5",
            attention
              ? "bg-warning-text text-warning-surface"
              : "bg-muted text-muted-foreground"
          )}
        >
          {shownCount(badge.count, t)}
        </span>
      )}
    </>
  );
}

/**
 * A contributed tab's panel body. Its badge is taken back as it unmounts, so
 * a tab no longer delivered leaves no count behind should it come back.
 */
function PlaceTabBody({
  setBadge,
  children,
}: {
  setBadge: PlaceTabProps["setBadge"];
  children: ReactNode;
}): ReactNode {
  useEffect(() => () => setBadge(null), [setBadge]);
  return children;
}
