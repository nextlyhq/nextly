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
import { Button, navigateTo } from "@nextlyhq/plugin-sdk/admin";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nextlyhq/ui";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { useEffect, useState, type JSX } from "react";

import type {
  BindingsToFixItem,
  BindingsToFixRow,
} from "../../bindings-report/contract";
import { PageBuilderBreadcrumb } from "../page-breadcrumb";
import { navigateWithin } from "../plain-click";

import { checkedWords } from "./checked-words";
import {
  checkedNow,
  disconnectRequestOf,
  disconnectRow,
  editorAddressOf,
  pickAddressOf,
  useBindingsToFix,
} from "./client";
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

/** A row's key, the same wherever the page names it. */
function rowKeyOf(
  item: BindingsToFixItem,
  row: BindingsToFixRow,
  index: number
): string {
  return `${item.documentKey}:${row.blocksField ?? ""}:${row.locale ?? ""}:${row.nodeId}:${row.prop}:${String(index)}`;
}

/** A refused write's own words, or a plain fallback. */
function reasonOf(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "The connection could not be removed. Try again.";
}

/** Where a row's Disconnect is: not pressed, running, or refused and why. */
type DisconnectState =
  | { readonly kind: "idle" }
  | { readonly kind: "working" }
  | { readonly kind: "refused"; readonly reason: string };

/** One binding's row. */
function BindingRow({
  item,
  row,
  onDisconnected,
}: {
  item: BindingsToFixItem;
  row: BindingsToFixRow;
  /** Called once the row's connection is removed. */
  onDisconnected: () => void;
}): JSX.Element {
  const href = editorAddressOf(item, row);
  const pickHref = pickAddressOf(item, row);
  const request = disconnectRequestOf(item, row);
  const [state, setState] = useState<DisconnectState>({ kind: "idle" });
  const disconnect = (): void => {
    if (request === undefined) return;
    setState({ kind: "working" });
    disconnectRow(request).then(
      refusal => {
        if (refusal === undefined) onDisconnected();
        else setState({ kind: "refused", reason: refusal });
      },
      (error: unknown) => setState({ kind: "refused", reason: reasonOf(error) })
    );
  };
  return (
    <tr className="border-b border-border last:border-b-0">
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
                disabled={state.kind === "working"}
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
  items,
  gone,
  onDisconnected,
}: {
  items: readonly BindingsToFixItem[];
  /** The rows disconnected here, left out until the report drops them. */
  gone: ReadonlySet<string>;
  onDisconnected: (key: string) => void;
}): JSX.Element {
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
          {items.flatMap(item =>
            item.rows.flatMap((row, index) => {
              const key = rowKeyOf(item, row, index);
              return gone.has(key)
                ? []
                : [
                    <BindingRow
                      key={key}
                      item={item}
                      row={row}
                      onDisconnected={() => onDisconnected(key)}
                    />,
                  ];
            })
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
  place,
  page,
  onPlace,
  onPage,
  gone,
  onDisconnected,
}: {
  report: ReturnType<typeof useBindingsToFix>;
  place: string;
  page: number;
  onPlace: (place: string) => void;
  onPage: (page: number) => void;
  gone: ReadonlySet<string>;
  onDisconnected: (key: string) => void;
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
                <BindingsTable
                  items={report.data?.items ?? []}
                  gone={gone}
                  onDisconnected={onDisconnected}
                />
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
  // Rows disconnected here: a write marks its page for the report's job,
  // which drops the row shortly after, so until then the page leaves it out
  // itself and says it was done.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const [disconnected, setDisconnected] = useState(false);
  const report = useBindingsToFix({
    ...(place === "all" ? {} : { place }),
    page,
  });
  const meta = report.data?.meta;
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
          <h1 className="text-xl font-semibold tracking-tight">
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
        place={place}
        page={page}
        onPlace={value => {
          setPlace(value);
          setPage(1);
        }}
        onPage={setPage}
        gone={gone}
        onDisconnected={key => {
          setGone(current => new Set(current).add(key));
          setDisconnected(true);
          report.refetch();
        }}
      />
    </div>
  );
}
