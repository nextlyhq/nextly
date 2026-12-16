"use client";

/**
 * The editor's inspector, given the same readings the canvas draws with.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/inspector/editor-inspector
 */
import {
  InspectorPanel,
  type ComponentFieldsHost,
  type ComponentVariantsHost,
  type SharedStylesHost,
  type VariantPreviewState,
} from "@nextlyhq/builder/shell";
import { navigateTo } from "@nextlyhq/plugin-sdk/admin";
import type { Control, FieldValues } from "react-hook-form";

import { SETTINGS_PAGE_HREF } from "../../../overview/contract";
import { siteSheet } from "../../../site-style";
import { contributedInspector } from "../../contributed-blocks";
import {
  offerableFaces,
  offerableTokens,
  siteStyleStatus,
} from "../design/site-style-studios";
import type { CardVerbs, EditorView } from "../editor-view";
import { SelectedRegionCard } from "../header-footer/region-card";
import { inspectedVariantsOf } from "../header-footer/region-editing";
import { SetSettingsPanel } from "../header-footer/set-settings-panel";
import {
  PageReadMeter,
  type PageDataCount,
} from "../page-checks/page-read-meter";
import { DocumentSettingsPanel } from "../page-settings/document-settings-panel";
import {
  pageAddressOf,
  type PageFacts,
} from "../page-settings/editor-settings";
import { PageOrBlock } from "../page-settings/page-or-block";
import type { SettingsPlace } from "../page-settings/settings-place";

import { viewServices, withSettingMaker } from "./editor-services";

/** The entry's form and what the editor reads of it, for the panel's rows. */
interface EntryForm<TFieldValues extends FieldValues> {
  control: Control<TFieldValues>;
  page: PageFacts;
  /** The page's data count, which Page settings shows near the limit. */
  pageData: PageDataCount | null;
  /** The Settings place, where a plugin that edits SEO draws the search result. */
  place: SettingsPlace | null;
}

/** The inspector, given the same readings the canvas draws with. */
export function editorInspector<TFieldValues extends FieldValues>(
  view: EditorView & { manageFonts: () => void },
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
    canvasRender,
    chooseDevice,
    editedBreakpoint,
    liveBreakpoints,
    canvasSiteStyle,
    configSiteStyle,
    siteStylePending,
    siteStyleError,
    componentFacts,
    componentVariants,
  } = view;
  const choice = offersPageOrBlock(view);
  // The open document's own settings, editing the entry's form as its fields
  // do, saved with the page's draft: drawn with nothing selected, and beside
  // a selected block where the panel offers the choice.
  const settingsWith = (own: React.ReactNode | null): React.JSX.Element => (
    <DocumentSettingsPanel
      kind={view.initialDocument.kind}
      own={own}
      control={form.control as unknown as Control<FieldValues>}
      onOpenSettings={view.pages.openSettings}
      address={pageAddressOf(view, form.page)}
      // The same place Settings' General draws the search result at.
      place={form.place}
      // The page's data, shown once it nears its limit.
      pageData={<PageReadMeter count={form.pageData} place="settings" />}
      named={choice}
    />
  );
  const panel = (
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
        // The language the canvas's binding pass is given, its context's,
        // as the published page's is its route's.
        viewServices(view, canvasRender.context?.locale),
        // A placement's "Make this a setting of the component", held for
        // the page's Save.
        view.makeComponentSetting
      )}
      // A placement's exposed passage the canvas is editing in place: its
      // field in the placement panel is held meanwhile, as one editor serves
      // both.
      canvasPassage={view.inline.editingRich?.exposure ?? null}
      styleState={styleStateBinding}
      // A block just added from a panel is shown on Content, once per add.
      {...(view.addedFromAdd === undefined ? {} : { added: view.addedFromAdd })}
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
      // and "Manage fonts…", the way to the site's Fonts screen, to add one.
      fonts={{
        faces: offerableFaces(
          canvasSiteStyle,
          siteStylePending,
          siteStyleError
        ),
        fromCode: configSiteStyle.fonts ?? [],
        onManageFonts: view.manageFonts,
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
      // With nothing selected: the open document's own settings.
      documentSettings={own =>
        view.set !== undefined
          ? setSettingsOf(view, view.set, own, form.control)
          : settingsWith(own)
      }
    />
  );
  // Around every document, the choice drawn or not, so the panel keeps its
  // place, and its open tab, as a header is selected or edited in place.
  return (
    <PageOrBlock
      editor={editor}
      {...(choice ? { pageSettings: settingsWith(null) } : {})}
      // The state the canvas is held in (hover, say) is the Style tab's to
      // show and clear, and the tab leaves the screen with the block.
      onShowPage={() => styleStateBinding.onChange("base")}
    >
      {panel}
    </PageOrBlock>
  );
}

/**
 * Whether the panel offers "Page settings | Block": on a page, while what it
 * shows is the page or a block of it. A component, a saved section and a
 * template are their own settings with nothing selected, and a set has no
 * page. A header or footer selected, or edited in place, and a style being
 * edited on its own, are neither the page nor one of its blocks.
 */
export function offersPageOrBlock(
  view: Pick<EditorView, "set"> & {
    initialDocument: Pick<EditorView["initialDocument"], "kind">;
    editor: { selectedId: string | null };
    regionEditing: Pick<EditorView["regionEditing"], "area">;
    selectedRegion: Pick<EditorView["selectedRegion"], "card">;
    lookEditing: Pick<EditorView["lookEditing"], "look">;
  }
): boolean {
  if (view.initialDocument.kind !== "page" || view.set !== undefined) {
    return false;
  }
  if (view.regionEditing.area !== undefined) return false;
  // A selected block is what the panel shows, whatever was chosen before it.
  if (view.editor.selectedId !== null) return true;
  return (
    view.selectedRegion.card === undefined && view.lookEditing.look === null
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
        // A Single always shows the site's header, chosen in the site's
        // Settings, which its card links to; a page's card never shows the
        // link.
        onShowSiteSettings={() => navigateTo(SETTINGS_PAGE_HREF)}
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
