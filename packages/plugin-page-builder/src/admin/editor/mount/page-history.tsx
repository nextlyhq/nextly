"use client";

/**
 * A page's History in the editor: the list of its saved versions in the right
 * panel, a chosen version drawn read-only in the editor's middle, and that
 * version's Compare with current, Restore as draft and Back to current draft.
 *
 * The history is the admin's (`useDocumentViewHistory`): the list, the
 * comparison and the restore are the entry form's own, so this places them
 * and draws the version's blocks; it keeps no history of its own.
 *
 * Where each part sits, so the author's work is never touched by looking:
 *
 * - **Page, no version chosen:** the list takes the right panel's place. The
 *   right panel's own content stays mounted, hidden, so a block's settings
 *   come back as they were when History closes.
 * - **Page, a version chosen:** the shell's second view shows, as Details
 *   does: under the bar, a strip naming the version with its actions, the
 *   version's page drawn read-only, and the list beside it. The canvas steps
 *   aside, still mounted, so its undo history, selection, zoom, scroll and
 *   unsaved work are as they were on Back to current draft, and its keys are
 *   off meanwhile, so no key acts on a block out of sight.
 * - **Details:** the form's body as Details draws it (the admin shows a
 *   chosen version's fields in it, read-only), with the strip above it and
 *   the list beside it.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/mount/page-history
 */
import type { DocumentKind } from "@nextlyhq/blocks-engine";
import {
  DocumentHistoryPanel,
  useDocumentViewHistory,
  type DocumentViewHistory,
  type DocumentViewPastVersion,
} from "@nextlyhq/plugin-sdk/admin";
import { Button } from "@nextlyhq/ui";
import { useMemo, type JSX, type ReactNode } from "react";
import { useForm, type FieldValues } from "react-hook-form";

import { usePageLayoutRegions } from "../../page-layout";
import { PageMiniature } from "../../PageMiniature";
import { useRestingPageRender } from "../../use-resting-page-render";

import type { PageDetailsView } from "./page-details";
import { PAGE_HISTORY_WORDS } from "./page-history-words";
import { documentFrom, PLUGIN_SOURCE } from "./stored-document";

/** No values, one object, so a version still read gives its form none. */
const EMPTY_VALUES: FieldValues = {};

/** The width the version's page is drawn at before it is fitted to the middle. */
const VERSION_RENDER_WIDTH = 1280;

/** What the strip says of the version on screen. */
export function viewingSentence(version: DocumentViewPastVersion): string {
  const named = version.name === null ? "" : ` "${version.name}",`;
  const when = version.savedAt === "" ? "" : ` saved ${version.savedAt}`;
  const who = version.savedBy === "" ? "" : ` by ${version.savedBy}`;
  return `Viewing the version${named}${when}${who}. ${PAGE_HISTORY_WORDS.cannotEdit}`;
}

/** The strip over a chosen version: what it is, and what can be done with it. */
function PastVersionStrip({
  history,
  version,
}: {
  history: DocumentViewHistory;
  version: DocumentViewPastVersion;
}): JSX.Element {
  return (
    <div
      className="nx-pb-history-strip"
      role="region"
      aria-label="Version on screen"
      data-testid="page-history-strip"
    >
      <p className="nx-pb-history-strip__text">{viewingSentence(version)}</p>
      <div className="nx-pb-history-strip__actions">
        {history.compare ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={history.compare}
            disabled={history.restoring}
          >
            {PAGE_HISTORY_WORDS.compare}
          </Button>
        ) : null}
        {history.restore ? (
          <Button type="button" size="sm" onClick={history.restore}>
            {PAGE_HISTORY_WORDS.restore}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={history.backToCurrent}
          disabled={history.restoring}
        >
          {PAGE_HISTORY_WORDS.back}
        </Button>
      </div>
    </div>
  );
}

/** The value at a dotted form path (`hero.body`) in a version's values. */
function valueAt(
  values: Readonly<Record<string, unknown>>,
  path: string
): unknown {
  let at: unknown = values;
  for (const part of path.split(".")) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/** Where the editor's field sits in the version, and what it accepts. */
export interface VersionField {
  /** The field's form path. */
  name: string;
  /** Finds a repeater row's field by its id in a copy of the values. */
  pathIn: ((values: Record<string, unknown>) => string | undefined) | undefined;
  kinds: readonly DocumentKind[] | undefined;
}

/** The version's blocks, drawn read-only at the middle's width. */
function VersionPage({
  version,
  field,
}: {
  version: DocumentViewPastVersion;
  field: VersionField;
}): JSX.Element {
  const values = version.values;
  // A field in a repeater's row is found by the row's id in the version, and
  // is not there where the version holds no such row; never another row's.
  const path =
    values === undefined
      ? undefined
      : field.pathIn === undefined
        ? field.name
        : field.pathIn({ ...values });
  const document = useMemo(
    () =>
      documentFrom(
        values === undefined || path === undefined
          ? undefined
          : valueAt(values, path),
        field.kinds
      ),
    [values, path, field.kinds]
  );
  const page = useRestingPageRender(PLUGIN_SOURCE, document);
  // The header and footer the version chose, read from its own values in a
  // form of their own, never the live draft's choice: a version saved with no
  // header is drawn with none.
  const chosen = useForm<FieldValues>({
    values: values === undefined ? EMPTY_VALUES : { ...values },
  });
  const regions = usePageLayoutRegions(chosen.control, null).canvas;
  if (version.failed) {
    return (
      <p className="nx-pb-history-version__note" role="alert">
        {PAGE_HISTORY_WORDS.failed}
      </p>
    );
  }
  if (values !== undefined && path === undefined) {
    return (
      <p className="nx-pb-history-version__note" role="status">
        {PAGE_HISTORY_WORDS.notInVersion}
      </p>
    );
  }
  if (values === undefined || page.styleState === "pending") {
    return (
      <p
        className="nx-pb-history-version__note"
        role="status"
        aria-live="polite"
      >
        {PAGE_HISTORY_WORDS.loading}
      </p>
    );
  }
  return (
    <div
      className="nx-pb-history-version"
      data-testid="page-history-version"
      role="region"
      aria-label={`Version ${version.versionNo}, read-only`}
    >
      <PageMiniature
        document={document}
        siteStyles={page.siteStyles}
        render={page.render}
        renderWidth={VERSION_RENDER_WIDTH}
        // The whole page, which the middle scrolls, rather than a card's cap.
        maxHeight={Number.POSITIVE_INFINITY}
        {...(regions === undefined ? {} : { regions })}
      />
    </div>
  );
}

/**
 * The second view while History is in it: the strip over the version, what
 * the middle shows, and the list beside it. One shape whatever it holds, so
 * Details' own content keeps its place while a version's page is drawn over
 * it and goes again.
 */
function HistoryFrame({
  history,
  details,
  page,
  listBeside,
}: {
  history: DocumentViewHistory | null;
  details: ReactNode;
  /** The version's page, while one is drawn in place of Details. */
  page: ReactNode;
  /** Whether the list is drawn beside what the middle shows. */
  listBeside: boolean;
}): JSX.Element {
  const version = history?.version ?? null;
  return (
    <div className="nx-pb-history-frame">
      {history !== null && version !== null ? (
        <PastVersionStrip history={history} version={version} />
      ) : null}
      <div className="nx-pb-history-frame__row">
        <div className="nx-pb-history-frame__main">
          <div className="nx-pb-history-frame__details" hidden={page !== null}>
            {details}
          </div>
          {page}
        </div>
        {listBeside ? (
          <aside
            className="nx-pb-history-frame__side"
            aria-label={PAGE_HISTORY_WORDS.history}
          >
            <DocumentHistoryPanel className="nx-pb-history-panel" />
          </aside>
        ) : null}
      </div>
    </div>
  );
}

/** The editor's views with History placed in them. */
export interface PageHistoryView extends PageDetailsView {
  /** The right panel's content, with the list in its place while History is open. */
  inspector: (content: ReactNode) => ReactNode;
}

/**
 * History placed in the page's views: the second view shows while a version
 * is chosen in Page, and holds the strip and the list in Details; the right
 * panel holds the list otherwise. Without Details (a header and footer set's
 * own screen, a component) there is no page to show the history of, and the
 * views are as they were.
 */
export function usePageHistoryView(
  views: PageDetailsView,
  field: VersionField
): PageHistoryView {
  const admin = useDocumentViewHistory();
  const details = views.shell.details;
  const history =
    details === undefined || admin?.offered !== true ? null : admin;
  const version = history?.version ?? null;
  const open = history?.open === true;
  // A version chosen while the canvas would show: its page is drawn in the
  // second view, over the canvas, which keeps everything it holds.
  const onPage = version !== null && details?.shown !== true;
  const page = useMemo(
    () =>
      onPage && version !== null ? (
        <VersionPage version={version} field={field} />
      ) : null,
    [onPage, version, field]
  );
  const content = details?.content;
  const framed = useMemo(
    () =>
      content === undefined ? undefined : (
        <HistoryFrame
          history={history}
          details={content}
          page={page}
          // The list is drawn here only while this view shows; otherwise it
          // is in the right panel. Never both, so it has one place to be.
          listBeside={open && (details?.shown === true || onPage)}
        />
      ),
    [history, content, page, open, details?.shown, onPage]
  );
  // The right panel's own content keeps one place in the tree whether the
  // list is drawn or not, so a block's settings are not drawn afresh.
  const listInPanel = open && !onPage && details?.shown !== true;
  const inspector = useMemo(
    () =>
      (own: ReactNode): ReactNode => (
        <>
          <div className="nx-pb-history-inspector" hidden={listInPanel}>
            {own}
          </div>
          {listInPanel ? (
            <DocumentHistoryPanel className="nx-pb-history-panel" />
          ) : null}
        </>
      ),
    [listInPanel]
  );
  if (details === undefined || framed === undefined) {
    return { ...views, inspector };
  }
  return {
    ...views,
    shell: { details: { shown: details.shown || onPage, content: framed } },
    // No key acts on the canvas while a version is drawn over it.
    canvasKeys: views.canvasKeys && !onPage,
    inspector,
  };
}
