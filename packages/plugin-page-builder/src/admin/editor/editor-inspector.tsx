"use client";

/**
 * The editor's inspector, given the same readings the canvas draws with.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/editor-inspector
 */
import {
  InspectorPanel,
  type ComponentFieldsHost,
  type ComponentVariantsHost,
  type SharedStylesHost,
  type VariantPreviewState,
} from "@nextlyhq/builder/shell";
import type { Control, FieldValues } from "react-hook-form";

import { siteSheet } from "../../site-style";
import { contributedInspector } from "../contributed-blocks";

import { FONTS_SCREEN_VIEW } from "./design-panel";
import { DocumentSettingsPanel } from "./document-settings-panel";
import { servicesFor, withSettingMaker } from "./editor-services";
import {
  openBuilderSets,
  pageAddressOf,
  type PageFacts,
} from "./editor-settings";
import type { CardVerbs, EditorView } from "./editor-view";
import { ManageSetsContext } from "./manage-sets";
import { PageReadMeter, type PageDataCount } from "./page-read-meter";
import { SelectedRegionCard } from "./region-card";
import { inspectedVariantsOf } from "./region-editing";
import { SetSettingsPanel } from "./set-settings-panel";
import type { SettingsPlace } from "./settings-place";
import {
  offerableFaces,
  offerableTokens,
  siteStyleStatus,
} from "./site-style-studios";

/** The entry's form and what the editor reads of it, for the panel's rows. */
interface EntryForm<TFieldValues extends FieldValues> {
  control: Control<TFieldValues>;
  page: PageFacts;
  /** The page's data count, which Page settings shows at every level. */
  pageData: PageDataCount | null;
  /** The Settings place, where a plugin that edits SEO draws the search result. */
  place: SettingsPlace | null;
}

/**
 * The right panel's page settings, whose header & footer menu works as
 * Page settings' does: "Manage headers & footers" opens the Pages panel at
 * its sets, and "Use a different header on this page" is offered.
 */
export function withBuilderSets(
  view: Pick<EditorView, "requestPanel" | "pages">,
  panel: React.ReactNode
): React.JSX.Element {
  return (
    <ManageSetsContext.Provider value={() => openBuilderSets(view)}>
      {panel}
    </ManageSetsContext.Provider>
  );
}

/** The inspector, given the same readings the canvas draws with. */
export function editorInspector<TFieldValues extends FieldValues>(
  view: EditorView,
  verbs: CardVerbs,
  sharedStyles: SharedStylesHost,
  form: EntryForm<TFieldValues>
): React.JSX.Element {
  const {
    editor,
    canvasElement,
    componentLibrary,
    styleStateBinding,
    classes,
    stylePolicy,
    styleCascade,
    traceDocument,
    canvasRender,
    chooseDevice,
    editedBreakpoint,
    liveBreakpoints,
    canvasSiteStyle,
    configSiteStyle,
    siteStylePending,
    siteStyleError,
    requestPanel,
    componentFacts,
    componentVariants,
  } = view;
  return (
    <InspectorPanel
      editor={editor}
      // While a header or footer is edited in place, its blocks are said to
      // be in it: "Navigation · in Site header".
      {...(view.editing.target.kind === "region"
        ? { editingIn: view.editing.target.label }
        : {})}
      // The SAME ref the canvas publishes its root through, so the style
      // tab reads the element a node is actually drawn as rather than
      // inferring one from the document. Two refs would let the panel
      // read a canvas that is not the one on screen.
      canvasRoot={canvasElement}
      // The SAME read the canvas resolves against, for the reason the
      // ref is the same ref: a selected instance's rows are read from the
      // very document the page is drawn from, and titled from the row
      // the same read returned.
      componentLibrary={componentLibrary}
      // A contributed block's own inspector, loaded by the app's generated
      // component map; a block whose inspector did not load keeps its
      // generated controls.
      inspectors={contributedInspector}
      // The verbs provider's own verbs and verdicts for Duplicate and Delete,
      // handed out of it because the inspector is drawn beside the canvas
      // rather than under it.
      verbs={verbs}
      contentServices={withSettingMaker(
        servicesFor(
          view.passages,
          view.locale,
          view.readMedia,
          view.searchMedia,
          view.entryCollection,
          view.userId,
          {
            entry: view.bindingEntry,
            page: view.editedDocument,
            canvas: view.canvasEntry,
          },
          // The language the canvas's binding pass is given, its context's,
          // as the published page's is its route's.
          canvasRender.context?.locale
        ),
        // A placement's "Make this a setting of the component", held for
        // the page's Save.
        view.makeComponentSetting
      )}
      // A placement's exposed passage the canvas is editing in place: its
      // field in the placement panel is held meanwhile, as one editor serves
      // both.
      canvasPassage={view.inline.editingRich?.exposure ?? null}
      styleState={styleStateBinding}
      classLibrary={classes.library}
      classLibraryAbsence={classes.absence}
      // The author's right, the style write and the reach reads, so a
      // shared style the block wears can become the Style tab's target.
      sharedStyles={sharedStyles}
      {...(view.lookEditing.look === null
        ? {}
        : {
            lookEditing: {
              look: view.lookEditing.look,
              onExit: view.lookEditing.exit,
              // The page's compile, asked of a block carrying the look, so
              // its empty fields show what they inherit.
              trace: traceDocument,
            },
          })}
      // The canvas's own render inputs, which a style editor's sample is
      // compiled from, so the sample draws as the canvas does.
      sampleRender={{
        siteStyles: siteSheet(canvasSiteStyle),
        render: canvasRender,
      }}
      policy={stylePolicy}
      cascade={styleCascade}
      breakpoints={canvasRender.styleContext.breakpoints}
      // The set above is the config's defaults until the stored one is read,
      // so a per-device hide waits for it.
      breakpointsStatus={siteStyleStatus(siteStylePending, siteStyleError)}
      // Which tier the Style tab writes to, and which tiers are live: the
      // canvas's answer rather than the panel's, as the frame's width is
      // what the page's media queries answer for.
      /*
       * Going to a tier is CHOOSING ITS DEVICE, never setting a second
       * piece of state saying which tier is being edited, so the device the
       * frame shows and the tier edits go to cannot disagree.
       */
      // Already a TIER, so it is stored directly rather than converted
      // to a width and back.
      onJumpToBreakpoint={chooseDevice}
      breakpoint={editedBreakpoint}
      liveBreakpoints={liveBreakpoints}
      tokens={offerableTokens(
        canvasSiteStyle,
        siteStylePending,
        siteStyleError
      )}
      // The Font control lists only what the site can draw: the faces the
      // canvas loads, of which those from the site's code cannot be removed,
      // and a way to the Fonts screen, over the left side, to add one.
      fonts={{
        faces: offerableFaces(
          canvasSiteStyle,
          siteStylePending,
          siteStyleError
        ),
        fromCode: configSiteStyle.fonts ?? [],
        onManageFonts: () => requestPanel("design", FONTS_SCREEN_VIEW),
      }}
      // "Edit block styles" under the Block style tiles: Design's Styles tab,
      // at the block's type.
      onEditBlockStyles={view.openBlockStyles}
      // A block's own custom CSS: lent only to a person who may change site
      // code; without it the panel draws no Custom CSS section.
      {...(view.blockCustomCss === undefined
        ? {}
        : { customCss: view.blockCustomCss })}
      // In a component's own view: the ids its live definition holds, which a
      // new field must never reuse, how far a removal reaches, and its name
      // for the card heading the view, which is the open document's title.
      // In a header or footer edited in place, its component's own.
      componentFields={
        view.regionEditing.area === undefined
          ? namedFacts(componentFacts, view.pageTitle)
          : view.regionEditing.componentFacts
      }
      // And how many placements chose a variant, for its delete dialog, and
      // the open variant, which the canvas previews. A header or footer
      // edited in place keeps its variants to its own view, opened by the
      // same "Edit component" the Components panel uses.
      componentVariants={inspectedVariantsOf(
        view.regionEditing,
        previewingHost(componentVariants, view.preview),
        view.componentView.onEditComponent
      )}
      // A header or footer selected on the canvas: what it is, where it
      // comes from and how to change it, in place of the page's settings.
      {...regionCardOf(view)}
      // With nothing selected: the open document's own settings, editing
      // the entry's form as Settings does, saved with the page's draft.
      documentSettings={own =>
        view.set !== undefined
          ? setSettingsOf(view, view.set, own, form.control)
          : withBuilderSets(
              view,
              <DocumentSettingsPanel
                kind={view.initialDocument.kind}
                own={own}
                control={form.control as unknown as Control<FieldValues>}
                onOpenSettings={view.pages.openSettings}
                address={pageAddressOf(view, form.page)}
                // The same place Settings' General draws the search result at.
                place={form.place}
                // The page's data at every level, so it can always be found.
                pageData={
                  <PageReadMeter count={form.pageData} place="settings" />
                }
              />
            )
      }
    />
  );
}

/**
 * With nothing selected on a set's screen: the set's settings, or while its
 * header or footer is edited in place, that component's own, as the
 * builder draws them, never the set's around it.
 */
export function setSettingsOf<TFieldValues extends FieldValues>(
  view: Pick<EditorView, "regionEditing">,
  set: NonNullable<EditorView["set"]>,
  own: React.ReactNode | null,
  control: Control<TFieldValues>
): React.ReactNode {
  if (view.regionEditing.area !== undefined) return own;
  return (
    <SetSettingsPanel
      set={set}
      control={control as unknown as Control<FieldValues>}
      onEditArea={view.regionEditing.requestEdit}
    />
  );
}

/**
 * The selected header or footer's card, drawn afresh for each region chosen
 * so its pages are counted as they stand; nothing while none is selected.
 */
function regionCardOf(view: EditorView): { regionCard?: React.ReactNode } {
  const facts = view.selectedRegion.card;
  // While it is edited, the inspector edits its blocks instead.
  if (facts === undefined || view.regionEditing.area !== undefined) return {};
  const { requestEdit } = view.regionEditing;
  return {
    regionCard: (
      <SelectedRegionCard
        key={`${facts.area}:${facts.componentId}`}
        facts={facts}
        onEdit={
          requestEdit === undefined ? undefined : () => requestEdit(facts.area)
        }
        onOpenSettings={view.pages.openSettings}
        // On a set's own screen the header is chosen in the set's settings,
        // which clearing the selection shows.
        onShowSetSettings={
          view.set === undefined
            ? undefined
            : view.selectedRegion.selection.clear
        }
      />
    ),
  };
}

/** The variants host, holding the open variant for the canvas to preview. */
function previewingHost(
  host: ComponentVariantsHost | undefined,
  preview: VariantPreviewState
): ComponentVariantsHost {
  return { ...host, preview: preview.binding };
}

/** The component facts with the component's name, or nothing for a page. */
function namedFacts(
  facts: ComponentFieldsHost | undefined,
  title: string | undefined
): ComponentFieldsHost | undefined {
  if (facts === undefined || title === undefined || title === "") return facts;
  return { ...facts, name: title };
}
