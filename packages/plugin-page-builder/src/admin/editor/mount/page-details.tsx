"use client";

/**
 * A page's Details: the entry's own form body, drawn by the admin in place
 * of the canvas, with the tabs other plugins add to the editor's Settings
 * place after the form's own, in the same row, and the page's Code tab last.
 *
 * The page's fields are edited here rather than in a Settings dialog: the
 * same form, the same values and the same unsaved work as the canvas, so a
 * value changed here is the value everywhere else in the editor.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/mount/page-details
 */
import type { DocumentKind } from "@nextlyhq/blocks-engine";
import type { BuilderShellProps } from "@nextlyhq/builder/shell";
import {
  DocumentDetailsBody,
  useDocumentDetails,
  usePlaceTabs,
  type DocumentDetails,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useMemo, useRef, type JSX } from "react";

import { placeTabsOf, usePageCodeTab } from "../page-settings/settings-dialog";
import type { SettingsPlace } from "../page-settings/settings-place";
import {
  useSettingsTabRequestState,
  type SettingsTabRequest,
} from "../page-settings/settings-tab-request";

export function PageDetails({
  place,
  fieldName,
}: {
  /** The editor's Settings place, whose tabs show here too. */
  place: SettingsPlace | null;
  /** The form path of the field the builder edits. */
  fieldName: string;
}): JSX.Element {
  const details = useDocumentDetails();
  // A tab's way back to the page's own fields is Details' own first tab.
  const tabs = usePlaceTabs(
    placeTabsOf(place, () => details?.show(true, { tab: null }))
  );
  // The page's own code, last, for someone who may change the site's
  // settings, as Page settings had it.
  const code = usePageCodeTab(fieldName, place);
  return (
    <div className="nx-pb-page-details" data-testid="page-details">
      <DocumentDetailsBody tabs={code === null ? tabs : [...tabs, code]} />
    </div>
  );
}

/** What the editor does with a page's Details. */
export interface PageDetailsView {
  /** Details' state, for Page settings' doors; null without Details. */
  details: DocumentDetails | null;
  /** What the shell draws in place of the canvas, or none. */
  shell: Pick<BuilderShellProps, "details">;
  /** Whether the canvas's keys are the author's: not while Details shows. */
  canvasKeys: boolean;
  /** Page settings opened at a plugin check's tab, and heard closing. */
  settingsTabs: SettingsTabRequest;
}

/**
 * The page's Details in the editor: offered for a page the editor edits as
 * a page (not a header and footer set's own screen, a component or a
 * design), where the admin gives the view the form's body. The shell draws
 * it in place of the canvas, Page settings' doors open it, and the block
 * keys, which act on a canvas then out of sight, are off while it shows, so
 * Delete never removes a hidden block. As Details is shown, the canvas's
 * unsaved work is handed to the form, so the fields read the page as it is
 * on screen; nothing is stored, and nothing is undone. With it, the
 * editor's request to open Settings at a tab, which every door goes through.
 */
export function usePageDetailsView(
  mount: { initialDocument: { kind: DocumentKind } },
  /** The header and footer set whose own screen this is, if it is one. */
  set: unknown,
  place: SettingsPlace | null,
  handOver: () => void,
  view: DetailsEditorView
): PageDetailsView {
  const settingsTabs = useSettingsTabRequestState(view.pages.openSettings);
  const page = mount.initialDocument.kind === "page" && set === undefined;
  // Offered on a page: a refused field's "Show me" opens it at the field.
  const offered = useDocumentDetails({ offer: page });
  const details = page ? offered : null;
  const shown = details?.shown === true;
  useFollowedCanvas(details, view, handOver);
  // The field the builder edits, as the place names it to its tabs.
  const fieldName = place?.tabProps.designField ?? "";
  const content = useMemo(
    () => <PageDetails place={place} fieldName={fieldName} />,
    [place, fieldName]
  );
  return {
    details,
    shell: details === null ? {} : { details: { shown, content } },
    canvasKeys: !shown,
    settingsTabs,
  };
}

/** What Details reads of the editor: its page, its panels and its Settings. */
interface DetailsEditorView {
  pages: { openSettings: () => void };
  page: { document: unknown; selection: { ids: readonly string[] } };
  openPanelRequest: unknown;
}

/**
 * Details and the canvas kept in step. While Details shows, the form holds
 * the page as it is on the canvas: handed over as Details is shown and again
 * after each change the bar makes to it there (Undo, Redo). And anything
 * that acts on the canvas from the bar (a check's fix selecting a block, a
 * search result adding or selecting one, "Go to Layers" opening a panel)
 * shows the canvas, so it never acts out of sight.
 */
function useFollowedCanvas(
  details: DocumentDetails | null,
  view: DetailsEditorView,
  handOver: () => void
): void {
  const shown = details?.shown === true;
  const latest = useRef({ handOver, details });
  latest.current = { handOver, details };
  const { document, selection } = view.page;
  useEffect(() => {
    if (shown) latest.current.handOver();
  }, [shown, document]);
  const selected = selection.ids.join(" ");
  const request = view.openPanelRequest;
  const before = useRef({ selected, request });
  useEffect(() => {
    const was = before.current;
    before.current = { selected, request };
    if (was.selected === selected && was.request === request) return;
    const now = latest.current.details;
    if (now?.shown === true) now.show(false);
  }, [selected, request]);
}
