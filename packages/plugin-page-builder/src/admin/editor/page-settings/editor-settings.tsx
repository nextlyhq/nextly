"use client";

/**
 * The editor's Settings: what the editor reads of the page's own fields, the
 * share preview built from the page as it is now, and the dialog the shell's
 * rail opens.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/page-settings/editor-settings
 */
import type { DocumentKind } from "@nextlyhq/blocks-engine";
import {
  prepareDocumentForRead,
  registeredBlocks,
} from "@nextlyhq/blocks-react";
import {
  useLatestCallback,
  useLatestOptionalCallback,
  type BuilderShell,
} from "@nextlyhq/builder/shell";
import {
  useDocumentIdentity,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import {
  useFormState,
  useWatch,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_SETTINGS_ROUTE_PATH,
  type SiteSettingsRead,
} from "../../../library-contract";
import { usePageChoiceFollowed } from "../../page-layout";
import type { SettingsTab } from "../../settings/settings-words";
import { RemountOnStyleReplay } from "../design/site-style-history";
import { siteStyleStatus } from "../design/site-style-studios";
import type { EditorView } from "../editor-view";
import { ManageSetsContext } from "../header-footer/manage-sets";
import {
  SiteSettingsDialog,
  type SettingsBreakpoints,
} from "../site-settings/settings-site";

import {
  settingsAddressOf,
  useSavedRevision,
  type SettingsAddress,
} from "./settings-address";
import { SettingsDialog } from "./settings-dialog";
import { HeaderFooterMenu } from "./settings-general";
import type { SettingsPlace } from "./settings-place";
import { SettingsTabRequestContext } from "./settings-tab-request";
import {
  sharePreview,
  type SharePreview,
  type ShareSeoFields,
} from "./share-preview";

/** What the editor reads of the page's own fields as the author has them now. */
export interface PageFacts {
  /** The form's `title` while it is text, for the top bar and the preview. */
  title: string | undefined;
  /** The SEO plugin's fields, where the document has them. */
  seo: ShareSeoFields | undefined;
  /**
   * The page whose saved address Settings reads, and whether its slug has
   * changed since the save, or null for a document never saved.
   */
  address: Omit<SettingsAddress, "locale"> | null;
}

/** The field a page's address is made from, where the collection has one. */
const SLUG_FIELD = "slug";

export function usePageFacts<TFieldValues extends FieldValues>(
  control: Control<TFieldValues>
): PageFacts {
  const [title, seo, slug]: unknown[] = useWatch({
    control,
    name: ["title", "seo", SLUG_FIELD] as Path<TFieldValues>[],
  });
  // The form's defaults are what the last load or save stored, so the slug
  // there is the saved one, the slug the server's address is read for.
  const { defaultValues } = useFormState({
    control,
    name: SLUG_FIELD as Path<TFieldValues>,
  });
  const saved: unknown = (
    defaultValues as Record<string, unknown> | undefined
  )?.[SLUG_FIELD];
  return {
    title: typeof title === "string" ? title : undefined,
    seo: seo !== null && typeof seo === "object" ? seo : undefined,
    address: useKeptAddress(
      settingsAddressOf(
        useDocumentIdentity(),
        slug,
        saved,
        useSavedRevision(defaultValues)
      )
    ),
  };
}

/**
 * The address as one value while what it says is the same: it is worked out
 * afresh on every render, and Settings, which shows it, is drawn again only
 * for a value that changed.
 */
function useKeptAddress(next: PageFacts["address"]): PageFacts["address"] {
  const kept = useRef(next);
  if (!sameAddress(kept.current, next)) kept.current = next;
  return kept.current;
}

/**
 * Whether two addresses say the same thing: every field the same, the page by
 * its collection and id. Every field, rather than a list of them, so a field
 * the address gains is compared too.
 */
function sameAddress(
  a: PageFacts["address"],
  b: PageFacts["address"]
): boolean {
  if (a === null || b === null) return a === b;
  const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const field of fields as Set<keyof typeof a>) {
    if (field === "page") {
      if (a.page.collection !== b.page.collection || a.page.id !== b.page.id)
        return false;
    } else if (a[field] !== b[field]) return false;
  }
  return true;
}

/**
 * How a shared link to the page would look, from the page as the published
 * route reads it: prepared with the canvas's own inputs (the same resolver,
 * limits and component definitions), so a component's heading speaks for the
 * page as it does once published.
 */
function pagePreview(
  document: EditorView["editor"]["document"],
  canvasRender: Pick<
    EditorView["canvasRender"],
    "styleContext" | "definitions" | "limits"
  >,
  page: Pick<PageFacts, "seo" | "title">
): SharePreview {
  const resolver = registeredBlocks();
  const prepared = prepareDocumentForRead(document, {
    resolver,
    styleContext: canvasRender.styleContext,
    definitions: canvasRender.definitions,
    ...(canvasRender.limits === undefined
      ? {}
      : { limits: canvasRender.limits }),
  });
  return sharePreview({
    seo: page.seo,
    document: prepared,
    pageTitle: page.title ?? "",
    definitions: type => resolver.get(type),
  });
}

/**
 * The page whose saved address Settings and the right panel read, in the
 * language being edited, as a localized slug is; null for a page never saved.
 */
export function pageAddressOf(
  view: Pick<EditorView, "locale">,
  page: Pick<PageFacts, "address">
): SettingsAddress | null {
  if (page.address === null) return null;
  return {
    ...page.address,
    ...(view.locale === undefined ? {} : { locale: view.locale }),
  };
}

/** What Settings is drawn for besides the editor's view and the page. */
export interface SettingsFor {
  /** Which document is open: a page gets General, Fields and its address. */
  kind: DocumentKind;
  /** The form path of the field the builder edits. */
  fieldName: string;
  /** The entry's form, which the header & footer menu writes through. */
  control: Control<FieldValues>;
  /** Opens the document's form, as the ⋯ menu's "Open as form" does. */
  openAsForm?: (() => void) | undefined;
}

/** What the shell hands its Settings dialog. */
type DialogState = Parameters<RenderSettings>[0];

/**
 * Which Settings the shell's dialog is, decided as it opens and kept while
 * it closes: the site's Settings for the left bar's gear and for a request
 * that asked for it (the command search's "Screen sizes", on that tab);
 * Page settings for every other request (the right panel's "All page
 * settings…", a Pages row's "Settings", a page check's fix).
 */
function SettingsDoor({
  dialog,
  site,
  children,
}: {
  dialog: DialogState;
  site: (initialTab: SettingsTab) => ReactNode;
  children: ReactNode;
}): ReactNode {
  const request = useContext(SettingsTabRequestContext);
  const [door, setDoor] = useState<SettingsTab | "page">("page");
  const [wasOpen, setWasOpen] = useState(false);
  // Decided while drawing, as the dialog opens, so its first frame is the
  // right one; the ask itself is peeked here and taken once it has opened.
  if (dialog.open !== wasOpen) {
    setWasOpen(dialog.open);
    if (dialog.open) {
      const asked = request?.siteAsked() === true;
      setDoor(
        asked ? "screenSizes" : dialog.openedBy === "rail" ? "general" : "page"
      );
    }
  }
  useEffect(() => {
    if (dialog.open) request?.takeSite();
  }, [dialog.open, request]);
  return door === "page" ? children : site(door);
}

/**
 * The site's Settings over the editor: the admin's Settings screen in a
 * dialog, its breakpoints the ones the canvas draws with, saved through the
 * editor so the canvas and the device buttons follow at once.
 */
function EditorSiteSettings({
  dialog,
  initialTab,
  breakpoints,
}: {
  dialog: DialogState;
  initialTab: SettingsTab;
  breakpoints: SettingsBreakpoints;
}): JSX.Element {
  const site = usePluginRoute<SiteSettingsRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_SETTINGS_ROUTE_PATH,
    staleTime: 0,
    enabled: dialog.open,
  });
  return (
    <SiteSettingsDialog
      open={dialog.open}
      onOpenChange={dialog.onOpenChange}
      returnFocus={dialog.returnFocus}
      site={site}
      breakpoints={breakpoints}
      initialTab={initialTab}
    />
  );
}

/** What the shell draws Page settings with. */
type RenderSettings = NonNullable<
  React.ComponentProps<typeof BuilderShell>["renderSettings"]
>;

/**
 * The builder's own list of header & footers: the Pages panel, opened at
 * its Header & footer group. Where a page's "Manage headers & footers"
 * goes, from Page settings and from the right panel alike.
 */
export function openBuilderSets(
  view: Pick<EditorView, "requestPanel" | "pages">
): void {
  view.requestPanel("pages");
  view.pages.revealSets();
}

/**
 * The shell's Settings dialog: the site's Settings for the rail's gear (its
 * breakpoints read from the same answer the canvas and the device buttons
 * are), and Page settings for the editor's own requests, with the entry's
 * own fields and a share preview built from the page as it is now.
 *
 * One function while what Settings shows is the same. Nothing in it shows the
 * selected block, and the shell draws it again only for a new function (or as
 * it opens or closes), so a selection draws none of it. It is built from the
 * values it shows, the page's document among them (the share preview is
 * prepared from it while Settings is open), so an edit, an undo or a rename
 * hands the shell a new one; its handlers are read when pressed.
 */
export function useEditorSettings(
  view: EditorView,
  page: PageFacts,
  place: SettingsPlace | null,
  of: SettingsFor
): RenderSettings {
  const { canvasRender, siteStylePending, siteStyleError, locale, pages } =
    view;
  const { document } = view.editor;
  const { styleContext, definitions, limits } = canvasRender;
  const { breakpoints } = styleContext;
  const hasPageLayout = view.pageLayout !== null;
  const settingsKey = pages.settingsRequest?.count ?? 0;
  const { title, seo, address: savedAddress } = page;
  const { kind, fieldName, control } = of;
  // Read when pressed, so the function below need not change with them.
  const saveBreakpoints = useLatestCallback(view.saveBreakpoints);
  const refreshSiteStyle = useLatestCallback(view.refreshSiteStyle);
  const openAsForm = useLatestOptionalCallback(of.openAsForm);
  // The page's header & footer menu's "Manage headers & footers", and the
  // site default line: Settings closes itself first, as it may be left (it
  // asks over an unsaved draft); then the Pages panel opens on its sets.
  const manageSets = useLatestCallback(() => openBuilderSets(view));
  // The page's header & footer choice, followed for as long as the page is
  // open here rather than while one of its menus is drawn.
  usePageChoiceFollowed(control, hasPageLayout && kind === "page");
  const address = useMemo(
    () => pageAddressOf({ locale }, { address: savedAddress }),
    [locale, savedAddress]
  );
  return useMemo(
    (): RenderSettings =>
      // Remounted when a style change is undone or redone, as every surface
      // showing the site's style is, so its breakpoints show the set
      // replayed. Drawn afresh for each request to open it (the right
      // panel's "All page settings…", a Pages row's "Settings"), so it opens
      // on the page's own first tab, whichever tab it was left on.
      dialog => (
        <SettingsDoor
          dialog={dialog}
          site={initialTab => (
            <RemountOnStyleReplay>
              <EditorSiteSettings
                dialog={dialog}
                initialTab={initialTab}
                breakpoints={{
                  value: breakpoints,
                  onSave: saveBreakpoints,
                  status: siteStyleStatus(siteStylePending, siteStyleError),
                  refresh: refreshSiteStyle,
                }}
              />
            </RemountOnStyleReplay>
          )}
        >
          <RemountOnStyleReplay>
            <ManageSetsContext.Provider value={manageSets}>
              <SettingsDialog
                key={settingsKey}
                {...dialog}
                kind={kind}
                pageTitle={title}
                fieldName={fieldName}
                // Other plugins' tabs, in the same row as the page's own.
                place={place}
                // The page's header & footer, where its form has one.
                headerFooter={
                  hasPageLayout ? <HeaderFooterMenu control={control} /> : null
                }
                openAsForm={openAsForm}
                // Built only while the dialog is drawn, from the page on screen.
                share={
                  // Prepared only while Settings is open: the shell asks for
                  // the dialog again each time it opens or closes.
                  dialog.open
                    ? pagePreview(
                        document,
                        { styleContext, definitions, limits },
                        { seo, title }
                      )
                    : { title: title ?? "" }
                }
                address={address}
              />
            </ManageSetsContext.Provider>
          </RemountOnStyleReplay>
        </SettingsDoor>
      ),
    [
      manageSets,
      settingsKey,
      kind,
      title,
      fieldName,
      place,
      hasPageLayout,
      control,
      openAsForm,
      document,
      styleContext,
      definitions,
      limits,
      seo,
      address,
      breakpoints,
      saveBreakpoints,
      siteStylePending,
      siteStyleError,
      refreshSiteStyle,
    ]
  );
}
