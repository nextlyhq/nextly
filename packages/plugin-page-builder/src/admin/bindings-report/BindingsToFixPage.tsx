"use client";

/**
 * The "Missing fields" page: every connected field on the site that no longer
 * fits what it reads, for the people who edit pages, each with a way into
 * the editor at its block.
 *
 * A schema change (a field renamed, a Single's field removed, a block's prop
 * retyped) leaves a binding stored and showing its fallback rather than
 * breaking the page; this is where an author finds them. One row per binding:
 * the document, the block and prop, what it reads, what changed, and what a
 * visitor sees meanwhile. The places (pages, components, patterns, layouts,
 * other entries, Singles) filter it through the admin's own tabs, each with
 * its count, which stays whatever tab is open.
 *
 * Laid out as the admin's own pages are: its breadcrumb and heading, its page
 * padding, and its table on a card. The count comes from the stored report,
 * with when every document was last checked; while a check runs, the last
 * result shows with "Checking…" beside it, never a spinner in its place.
 *
 * @module admin/bindings-report/BindingsToFixPage
 */
import { CONNECT_WORDS } from "@nextlyhq/builder";
import {
  apiErrorMessage,
  Button,
  navigateTo,
} from "@nextlyhq/plugin-sdk/admin";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nextlyhq/ui";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { useEffect, useRef, useState, type JSX } from "react";

import type {
  BindingsToFixItem,
  BindingsToFixRow,
} from "../../bindings-report/contract";
import { PageBuilderBreadcrumb } from "../page-breadcrumb";
import { navigateWithin } from "../plain-click";

import { checkedWords } from "./checked-words";
import {
  checkedNow,
  editorAddressOf,
  pickAddressOf,
  useBindingsToFix,
} from "./client";
import { disconnectRequestOf, disconnectRow } from "./disconnect";
import {
  useDisconnectedRows,
  type DisconnectedRows,
} from "./use-disconnected-rows";
import { useFreshCounts } from "./use-fresh-counts";
import { boundTo, visitorsSee, whatChanged, whereBound } from "./words";

/** The places a document lives, as the tabs name them, in tab order. */
const PLACES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "pages", label: "Pages" },
  { value: "components", label: "Components" },
  { value: "patterns", label: "Sections" },
  { value: "layouts", label: "Header & footer" },
  { value: "entries", label: "Entries" },
  { value: "singles", label: "Singles" },
];

/** A document's place, as its chip names it. */
const PLACE_LABEL: Readonly<Record<string, string>> = {
  pages: "Page",
  components: "Component",
  patterns: "Section",
  layouts: "Header & footer",
  entries: "Entry",
  singles: "Single",
};

/**
 * A row's key, by the binding it lists rather than its place in the list, so
 * a row the report drops leaves the others' state (a refusal said under one)
 * where it was.
 */
function rowKeyOf(item: BindingsToFixItem, row: BindingsToFixRow): string {
  return `${item.documentKey}:${row.blocksField ?? ""}:${row.locale ?? ""}:${row.nodeId}:${row.prop}`;
}

/** One row of the table, with its key. */
interface KeyedRow {
  readonly item: BindingsToFixItem;
  readonly row: BindingsToFixRow;
  readonly key: string;
}

/**
 * Each row of `items` with its key, counted on where two rows list the same
 * binding (as a repeated read could), so no key is drawn twice.
 */
function keyedRows(items: readonly BindingsToFixItem[]): KeyedRow[] {
  const seen = new Map<string, number>();
  return items.flatMap(item =>
    item.rows.map(row => {
      const base = rowKeyOf(item, row);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return {
        item,
        row,
        key: count === 0 ? base : `${base}#${String(count)}`,
      };
    })
  );
}

/** The first action of a row, where focus goes once the row beside it goes. */
function firstActionOf(row: Element | null | undefined): HTMLElement | null {
  return (
    row?.querySelector<HTMLElement>("a[href], button:not([disabled])") ?? null
  );
}

/** A refused write's reasons, as the admin reads them, or a plain fallback. */
const reasonOf = (error: unknown): string =>
  apiErrorMessage(error, "The connection could not be removed. Try again.");

/** Where a row's Disconnect is: not pressed, running, or refused and why. */
type DisconnectState =
  | { readonly kind: "idle" }
  | { readonly kind: "working" }
  | { readonly kind: "refused"; readonly reason: string };

/** One binding's row. */
function BindingRow({
  item,
  row,
  held,
  onWorking,
  onDisconnected,
}: {
  item: BindingsToFixItem;
  row: BindingsToFixRow;
  /** Another row of the same document is being disconnected. */
  held: boolean;
  /** Told when this row's Disconnect starts and ends. */
  onWorking: (working: boolean) => void;
  /**
   * Called once the row's connection is removed, with where focus goes:
   * the next row's first action, else the one before, else nowhere here.
   */
  onDisconnected: (focusNext: HTMLElement | null) => void;
}): JSX.Element {
  const href = editorAddressOf(item, row);
  const pickHref = pickAddressOf(item, row);
  const request = disconnectRequestOf(item, row);
  const [state, setState] = useState<DisconnectState>({ kind: "idle" });
  const own = useRef<HTMLTableRowElement>(null);
  const disconnect = (): void => {
    if (request === undefined) return;
    setState({ kind: "working" });
    onWorking(true);
    const refused = (reason: string): void => {
      onWorking(false);
      setState({ kind: "refused", reason });
    };
    disconnectRow(request).then(
      refusal => {
        if (refusal !== undefined) {
          refused(refusal);
          return;
        }
        onWorking(false);
        const element = own.current;
        onDisconnected(
          firstActionOf(element?.nextElementSibling) ??
            firstActionOf(element?.previousElementSibling)
        );
      },
      (error: unknown) => refused(reasonOf(error))
    );
  };
  return (
    <tr ref={own} className="border-b border-border last:border-b-0">
      <td className="px-4 py-3.5 align-top">
        <div className="font-medium text-foreground">{item.title}</div>
        <span className="mt-1.5 inline-block rounded-md border border-border px-2 py-px text-xs text-muted-foreground">
          {PLACE_LABEL[item.place] ?? item.place}
        </span>
      </td>
      <td className="px-4 py-3.5 align-top">
        <div className="text-foreground">
          {row.blockLabel === "" ? "Page metadata" : row.blockLabel}
        </div>
        <div className="mt-0.5 text-sm text-muted-foreground">
          {row.propLabel}
        </div>
      </td>
      <td className="px-4 py-3.5 align-top text-foreground">
        {boundTo(row, item.collectionLabel)}
      </td>
      <td className="px-4 py-3.5 align-top">
        <div className="flex items-start gap-2 text-foreground">
          <AlertTriangle
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 flex-none text-warning"
          />
          <span>{whatChanged(row, item.collectionLabel)}</span>
        </div>
        <div className="mt-1 text-sm text-muted-foreground">
          Visitors see {visitorsSee(row)}
        </div>
      </td>
      <td className="px-4 py-3.5 text-right align-top">
        {href === undefined ? (
          // A binding in another language: the builder edits the default
          // language only, so no link reaches it.
          <span className="inline-block max-w-[12rem] text-left text-xs text-muted-foreground">
            In the {row.locale} version, which the Page Builder doesn’t edit
          </span>
        ) : (
          <div className="flex flex-col items-end gap-2">
            <Button asChild variant="outline" size="sm">
              <a
                href={href}
                onClick={navigateWithin(href, navigateTo).onClick}
                aria-label={`Open ${whereBound(row)} on ${item.title} in the editor`}
              >
                Open in editor
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </a>
            </Button>
            {/* The editor opened at the block with this setting's field
                picker open, where the block still has the setting. */}
            {pickHref === undefined ? null : (
              <Button asChild variant="ghost" size="sm">
                <a
                  href={pickHref}
                  onClick={navigateWithin(pickHref, navigateTo).onClick}
                  aria-label={`Pick another field for ${whereBound(row)} on ${item.title}`}
                >
                  Pick another field
                </a>
              </Button>
            )}
            {/* Only where the page actions API can write the block; the
                other rows are fixed in the editor. */}
            {request === undefined ? null : (
              <Button
                variant="ghost"
                size="sm"
                // One write to a page at a time: the next row's dry run
                // reads the page the first one wrote.
                disabled={state.kind === "working" || held}
                aria-label={`${CONNECT_WORDS.disconnect} ${whereBound(row)} on ${item.title}`}
                onClick={disconnect}
              >
                {CONNECT_WORDS.disconnect}
              </Button>
            )}
            {state.kind === "refused" ? (
              <p
                role="alert"
                className="max-w-[16rem] text-left text-xs text-destructive"
              >
                {state.reason}
              </p>
            ) : null}
          </div>
        )}
      </td>
    </tr>
  );
}

/** The table of the bindings in one place, or every place. */
function BindingsTable({
  rows,
  onDisconnected,
}: {
  /** The rows shown: those of the report not disconnected here. */
  rows: readonly KeyedRow[];
  onDisconnected: (row: KeyedRow, focusNext: HTMLElement | null) => void;
}): JSX.Element {
  // The documents a row is being disconnected on, whose other rows wait.
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const working = (document: string, on: boolean): void =>
    setBusy(current => {
      const next = new Set(current);
      if (on) next.add(document);
      else next.delete(document);
      return next;
    });
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">Missing fields</caption>
        <thead>
          <tr className="border-b border-border text-left">
            {["Document", "Block", "Connected to", "What changed"].map(
              heading => (
                <th
                  key={heading}
                  scope="col"
                  className="px-4 py-3 text-xs font-semibold uppercase tracking-wide text-foreground"
                >
                  {heading}
                </th>
              )
            )}
            <th scope="col" className="px-4 py-3">
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            // Every row here was disconnected; the report's next check
            // brings the rest of the list, or says nothing is left.
            <tr>
              <td
                colSpan={5}
                className="px-4 py-8 text-center text-sm text-muted-foreground"
              >
                Nothing left to fix on this list.
              </td>
            </tr>
          ) : (
            rows.map(each => (
              <BindingRow
                key={each.key}
                item={each.item}
                row={each.row}
                held={busy.has(each.item.documentKey)}
                onWorking={on => working(each.item.documentKey, on)}
                onDisconnected={next => onDisconnected(each, next)}
              />
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/** The pages of a long report: previous, where you are, next. */
function Pager({
  page,
  totalPages,
  onPage,
}: {
  page: number;
  totalPages: number;
  onPage: (page: number) => void;
}): JSX.Element {
  return (
    <nav
      aria-label="Report pages"
      className="mt-4 flex items-center justify-end gap-3 text-sm text-muted-foreground"
    >
      <Button
        variant="outline"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        Previous
      </Button>
      <span aria-live="polite">
        Page {page} of {totalPages}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}

/** What the page shows when nothing is broken. */
function AllFit(): JSX.Element {
  return (
    <div className="rounded-lg border border-border bg-card px-6 py-16 text-center">
      {/* The words the overview uses for the same finished, empty check. */}
      <p className="text-base font-medium text-foreground">
        All fields connected
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        When a field, a Single or a block changes so a connection no longer
        fits, it shows up here.
      </p>
    </div>
  );
}

/**
 * What the page shows when nothing is stored yet but the check of every
 * document has not finished: not "all fit", which only a finished check can
 * say.
 */
function NotCheckedYet({ checking }: { checking: boolean }): JSX.Element {
  return (
    <div className="rounded-lg border border-border bg-card px-6 py-16 text-center">
      <p className="text-base font-medium text-foreground">
        {checking ? "Checking every connected field…" : "Not checked yet."}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        Any connection that no longer fits its field shows up here as soon as
        the check finds it.
      </p>
    </div>
  );
}

/** The report's body: loading, an error, all fitting, or the table. */
function ReportBody({
  report,
  rows,
  place,
  page,
  onPlace,
  onPage,
  gone,
  onDisconnected,
}: {
  report: ReturnType<typeof useBindingsToFix>;
  /** The report's rows, those disconnected here among them. */
  rows: readonly KeyedRow[];
  place: string;
  page: number;
  onPlace: (place: string) => void;
  onPage: (page: number) => void;
  /** The rows disconnected here that the report has not settled yet. */
  gone: DisconnectedRows;
  onDisconnected: (row: KeyedRow, focusNext: HTMLElement | null) => void;
}): JSX.Element {
  const meta = report.data?.meta;
  if (report.pending && report.data === undefined) {
    return (
      <div
        aria-busy="true"
        className="h-48 animate-pulse rounded-lg border border-border bg-card"
      />
    );
  }
  if (meta === undefined) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground"
      >
        The report could not be read. Reload the page to try again.
      </div>
    );
  }
  if (meta.bindings === 0) {
    return checkedNow(meta) ? (
      <AllFit />
    ) : (
      <NotCheckedYet checking={meta.checking} />
    );
  }
  const shown = rows.filter(each => !gone.has(each.key));
  // The whole report was on screen, a finished check's, and every row of it
  // is disconnected: nothing is left. While a check runs, only the list is
  // known to be empty, which the table says.
  if (
    checkedNow(meta) &&
    shown.length === 0 &&
    gone.size > 0 &&
    place === "all" &&
    meta.totalPages <= 1
  ) {
    return <AllFit />;
  }
  const places = PLACES.filter(entry => (meta.byPlace[entry.value] ?? 0) > 0);
  return (
    <>
      <Tabs value={place} onValueChange={onPlace}>
        {/* Scrolling sideways on a narrow screen, where every place's tab
            together is wider than the report. */}
        <TabsList aria-label="Show connected fields in" scrollable>
          <TabsTrigger value="all">
            All
            <span className="ml-1.5 text-muted-foreground">
              {meta.bindings}
            </span>
          </TabsTrigger>
          {places.map(entry => (
            <TabsTrigger key={entry.value} value={entry.value}>
              {entry.label}
              <span className="ml-1.5 text-muted-foreground">
                {meta.byPlace[entry.value] ?? 0}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
        {/* A panel for every tab, so each tab names a panel that is there;
            only the open one holds the table, read for its place. */}
        {["all", ...places.map(entry => entry.value)].map(value => (
          <TabsContent
            key={value}
            value={value}
            forceMount
            hidden={value !== place}
            className="mt-4"
          >
            {value === place ? (
              <>
                <BindingsTable rows={shown} onDisconnected={onDisconnected} />
                {meta.totalPages > 1 ? (
                  <Pager
                    page={page}
                    totalPages={meta.totalPages}
                    onPage={onPage}
                  />
                ) : null}
              </>
            ) : null}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}

/** The page. */
export function BindingsToFixPage(): JSX.Element {
  const [place, setPlace] = useState("all");
  const [page, setPage] = useState(1);
  const [disconnected, setDisconnected] = useState(false);
  const report = useBindingsToFix({
    ...(place === "all" ? {} : { place }),
    page,
  });
  const meta = report.data?.meta;
  const rows = keyedRows(report.data?.items ?? []);
  // Rows disconnected here: a write marks its page for the report's job,
  // which drops the row shortly after, so until then the page leaves it out
  // itself and says it was done.
  const { disconnected: gone, leaveOut } = useDisconnectedRows(
    rows,
    meta?.byPlace,
    report.refetch
  );
  // Where focus goes once a disconnected row is gone: the next row's first
  // action, else the heading, never the page's body.
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfter = useRef<HTMLElement | null | undefined>(undefined);
  useEffect(() => {
    const next = focusAfter.current;
    if (next === undefined) return;
    focusAfter.current = undefined;
    (next !== null && next.isConnected ? next : heading.current)?.focus();
  }, [gone]);
  const askedAfterDisconnect = useFreshCounts(meta?.bindings, report.refetch);
  // A place whose last binding a check cleared has no tab any more: back to
  // All, rather than an open tab that is not there.
  const placeGone =
    place !== "all" && meta !== undefined && (meta.byPlace[place] ?? 0) === 0;
  useEffect(() => {
    if (!placeGone) return;
    setPlace("all");
    setPage(1);
  }, [placeGone]);
  // A check that shrank the list leaves no page past its last: back to the
  // last page there is, so the bindings left stay reachable.
  const lastPage = meta?.totalPages;
  useEffect(() => {
    if (lastPage !== undefined && page > lastPage) setPage(lastPage);
  }, [page, lastPage]);
  return (
    <div className="min-h-[calc(100vh-4rem)] w-full max-w-full px-4 py-6 @sm/content:px-6 @sm/content:py-8 @2xl/content:px-8">
      <PageBuilderBreadcrumb page="Missing fields" />
      <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div>
          <h1
            ref={heading}
            // Reached by focus only, once the last row it was in goes.
            tabIndex={-1}
            className="text-xl font-semibold tracking-tight outline-none"
          >
            Missing fields
          </h1>
          {/* One sentence: what visitors see instead is each row's own
              line, so the explanation stays short. */}
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            These blocks show a field that was changed or removed. Open one to
            pick another field, or disconnect it.
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          {meta === undefined ? null : (
            <p
              className="whitespace-nowrap text-sm text-muted-foreground"
              aria-live="polite"
            >
              {checkedWords(meta)}
            </p>
          )}
          {/* Said once a row is disconnected, as the editor says it. */}
          <p role="status" className="text-sm text-muted-foreground">
            {disconnected ? CONNECT_WORDS.disconnected : null}
          </p>
        </div>
      </div>
      <ReportBody
        report={report}
        rows={rows}
        place={place}
        page={page}
        onPlace={value => {
          setPlace(value);
          setPage(1);
        }}
        onPage={setPage}
        gone={gone}
        onDisconnected={(row, next) => {
          focusAfter.current = next;
          leaveOut(row);
          setDisconnected(true);
          askedAfterDisconnect();
        }}
      />
    </div>
  );
}
