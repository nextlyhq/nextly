"use client";

/**
 * The selected field's settings: the shared settings panel, configured for
 * forms (`forms-field-surface`).
 *
 * `FieldInspector` places it by the window, as the Schema Builder places its
 * drawer: docked at the window's edge as a column of its own beside the whole
 * editor where there is room for both; over the list, which keeps its full
 * width underneath, where there is not; and as a full-screen sheet with a
 * back control on a phone. One panel in every place, so they cannot differ.
 *
 * @module admin/components/builder/FieldInspector
 */
import { FieldSettingsPanel } from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  toast,
} from "@nextlyhq/ui";
import { ArrowLeft } from "lucide-react";
import {
  type JSX,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { consentFieldEdit } from "../../../utils/consent";
import { oneResponseEditProblem } from "../../../utils/one-response-field";
import {
  useFieldBookkeeping,
  useFormBuilder,
} from "../../context/FormBuilderContext";

import { FORMS_FIELD_SURFACE } from "./forms-field-surface";
import { fromPanelField, toPanelField } from "./panel-field";

/** The id of the docked settings column, which a selected row controls. */
export const DOCKED_PANEL_ID = "form-field-settings";

/** From this window width the panel docks at the window's edge, room allowing. */
const WIDE = "(min-width: 1280px)";
/** From this window width the panel opens over the list; below it, a full-screen sheet. */
const OVER_LIST = "(min-width: 640px)";
/** The panel's width wherever it is not full-screen. */
const PANEL_WIDTH_PX = 480;
/** The narrowest the list may be left beside the docked panel. */
const MIN_LIST_WIDTH_PX = 480;

/**
 * Whether the window matches `query`. A window without `matchMedia` (a server
 * render, a test) matches nothing, so the panel opens as a sheet, which works
 * at any width.
 */
function useWindowMatches(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== "function") return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query]
  );
  return useSyncExternalStore(
    subscribe,
    () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia(query).matches,
    () => false
  );
}

/**
 * The width of the row the editor and the docked panel share, read from the
 * parent of `probe`, before paint and again as it changes; `null` where there
 * is no layout to read (a test).
 */
function useRowWidth(probe: { current: HTMLElement | null }): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const row = probe.current?.parentElement;
    if (!row) return;
    const measure = () => setWidth(row.getBoundingClientRect().width || null);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [probe]);
  return width;
}

/** Where the panel opens: docked, over the list, or a full-screen sheet. */
type PanelPlacement = "docked" | "over" | "sheet";

/**
 * The Schema Builder's rule for its drawer: docked on a wide window while the
 * list keeps `MIN_LIST_WIDTH_PX` beside it, over the list on a narrower one,
 * a sheet on a phone. A row that cannot be measured counts as roomy.
 */
function panelPlacement(
  wide: boolean,
  overList: boolean,
  rowWidth: number | null
): PanelPlacement {
  if (!overList) return "sheet";
  const roomy =
    rowWidth === null || rowWidth - PANEL_WIDTH_PX >= MIN_LIST_WIDTH_PX;
  return wide && roomy ? "docked" : "over";
}

/**
 * The selected field's settings panel, or `null` with no field selected.
 * `closable` offers the panel's own Close, for the docked column; under a row,
 * the row itself closes it.
 */
export function useFieldPanel(closable: boolean): ReactNode {
  const { fields, settings, selectedFieldId, selectField } = useFormBuilder();
  // A colleague's claim makes every setting read-only, as the provider holds it.
  const { savedFieldNames, readOnly, fieldKey, editField, restored } =
    useFieldBookkeeping();

  // Every field as the panel sees it, so a condition can name any of them.
  const panelFields = useMemo(
    () => fields.map(field => toPanelField(field, fieldKey(field.name))),
    [fields, fieldKey]
  );

  const index = fields.findIndex(field => field.name === selectedFieldId);
  if (index === -1) return null;
  const selected = fields[index];
  return (
    <FieldSettingsPanel
      // Opened afresh on the restored field after an Undo, so nothing the
      // panel keeps of its own shows what was taken back.
      key={restored}
      surface={FORMS_FIELD_SURFACE}
      field={panelFields[index]}
      ancestors={[]}
      siblings={panelFields}
      saved={savedFieldNames.has(selected.name)}
      readOnly={readOnly}
      onChange={next => {
        // A consent stays required, and the Email field one response per
        // email compares stays required, shown and an Email field: such an
        // edit is refused, and why said.
        const kept = consentFieldEdit(selected, fromPanelField(next));
        if ("refused" in kept) {
          toast.error(kept.refused);
          return;
        }
        const refused = oneResponseEditProblem(selected, kept.field, settings);
        if (refused !== undefined) {
          toast.error(refused);
          return;
        }
        editField(selected, kept.field, fields);
      }}
      onClose={closable ? () => selectField(null) : undefined}
    />
  );
}

/**
 * The selected field's settings, placed by the window (`panelPlacement`). The
 * docked column runs from under the bar to the window's bottom edge, its own
 * body scrolling. A zero-width probe stays in the editor's row whatever the
 * placement, so the room beside the list is measured even with no column.
 */
export function FieldInspector(): JSX.Element {
  const { selectField } = useFormBuilder();
  const probe = useRef<HTMLSpanElement>(null);
  const placement = panelPlacement(
    useWindowMatches(WIDE),
    useWindowMatches(OVER_LIST),
    useRowWidth(probe)
  );
  // A phone's sheet closes by its back control instead of a second Close.
  const panel = useFieldPanel(placement !== "sheet");
  const close = () => selectField(null);
  return (
    <>
      <span ref={probe} aria-hidden="true" className="w-0 shrink-0" />
      {panel !== null && placement === "docked" && (
        <aside
          id={DOCKED_PANEL_ID}
          aria-label="Field settings"
          className="sticky top-0 flex h-[var(--editor-scrollport,calc(100vh-var(--admin-bar-height)))] shrink-0 flex-col overflow-hidden border-l border-border bg-card"
          style={{ width: PANEL_WIDTH_PX }}
        >
          {panel}
        </aside>
      )}
      {panel !== null && placement !== "docked" && (
        <Sheet open onOpenChange={open => !open && close()}>
          <SheetContent
            id={DOCKED_PANEL_ID}
            side="right"
            // Over the list: the panel's width, or the window less 48px, so a
            // strip of the list stays in sight. On a phone: the whole screen.
            className="flex w-full flex-col p-0 sm:max-w-none [&>button]:hidden"
            style={
              placement === "over"
                ? { width: `min(${PANEL_WIDTH_PX}px, calc(100vw - 3rem))` }
                : undefined
            }
          >
            <SheetTitle className="sr-only">Field settings</SheetTitle>
            <SheetDescription className="sr-only">
              The selected field&apos;s settings.
            </SheetDescription>
            {placement === "sheet" && (
              <div className="border-b border-border px-2 py-2">
                <Button type="button" variant="ghost" size="sm" onClick={close}>
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  Back to fields
                </Button>
              </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col">{panel}</div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}
