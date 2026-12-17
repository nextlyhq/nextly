/**
 * The Fonts screen: the font each job uses on top ("Headings", "Body
 * text", each with "Change"), then the site's installed fonts in the admin's
 * standard table, and the two ways a font gets here: from the Google Fonts
 * catalogue, downloaded to the site, or uploaded as a file.
 *
 * ## One answer to "which font are my headings"
 *
 * The jobs read and write the same setting Design → Type's rows do, through
 * the same list of fonts (`site-font-roles`), so the screen and the panel
 * never disagree.
 *
 * ## It authors no variables
 *
 * The Variables tab creates and edits `fontFamily` variables. This screen
 * counts the places they reach as where a font is used, and says which of
 * them fall back when a font is removed.
 *
 * @module fonts-panel
 */
import type {
  FontFaceDef,
  NamedClass,
  SiteTextMap,
  SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
} from "@nextlyhq/ui";
import { ArrowLeft, ChevronDown } from "lucide-react";
import * as React from "react";

import { EDITOR_WORDS } from "../../glossary/editor-words";

import { FontCatalogueView, type FontCatalogue } from "./font-catalogue-view";
import { siteFamilies, type SiteFamily } from "./font-library";
import { FontTable } from "./font-table";
import { FontUploadEditor, type FontFaceUpload } from "./font-upload-editor";
import {
  UseForQuestion,
  useFamiliesUses,
  useUseFor,
  type FamilyUsesHere,
} from "./font-uses-view";
import { FontJobs } from "./site-font-roles";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";
import type { VariablesAccess } from "./variable-usage";

export type { FontFaceUpload } from "./font-upload-editor";
export type {
  CatalogueAddRequest,
  CatalogueFamilyView,
  FontCatalogue,
} from "./font-catalogue-view";

export interface FontsPanelProps {
  /**
   * Every face the page emits, or `undefined` while the host has not read
   * them. A real third state: a site may legitimately have no faces.
   */
  faces: readonly FontFaceDef[] | undefined;
  /** The faces the site's code supplies, which this tab cannot remove. */
  codeFaces?: readonly FontFaceDef[];
  /** The site's variables, whose `fontFamily` members this lists. */
  tokens: SiteTokenSet | undefined;
  /** Why the faces are absent, when they are. */
  absence?: "pending" | "failed";
  /** Shown, never changed: no add, no remove. */
  readOnly?: boolean;
  /** Open the Variables tab, where a font variable is changed. */
  onOpenTokens?: () => void;
  /**
   * Upload a font file. Resolves to a message when the host refused and to
   * `undefined` when it stored one. Absent hides the upload.
   */
  onAddFace?: (request: FontFaceUpload) => Promise<string | undefined>;
  /** What the file picker offers, as an `accept` attribute. */
  acceptFiles?: string;
  /**
   * Remove a family's stored faces. Resolves to a message when refused.
   * The files stay in the media library.
   */
  onRemoveFamily?: (family: SiteFamily) => Promise<string | undefined>;
  /** The Google Fonts catalogue, when the host offers one. */
  catalogue?: FontCatalogue;
  /**
   * How widely the site's variables are used, read for the font variables
   * naming each font, so its details say how many places use it. Absent,
   * no places are said.
   *
   * @experimental Settles with the Fonts screen.
   */
  usage?: VariablesAccess;
  /**
   * Write the site's variables, so a font that finishes adding can be made
   * the Body or Headings font at once. Absent, that is not asked.
   *
   * @experimental Settles with the Fonts screen.
   */
  onTokensChange?: (tokens: SiteTokenSet) => void;
  /**
   * The Site text rows the site's code supplies, which setting or taking
   * back a role keeps.
   *
   * @experimental Settles with the Fonts screen.
   */
  suppliedText?: SiteTextMap;
  /**
   * The site's classes, where the text styles Site text rows follow are, so
   * a font a row takes from one counts as the role's.
   *
   * @experimental Settles with the Fonts screen.
   */
  classes?: readonly NamedClass[];
  /**
   * What the last save of the site's variables said, when it failed. A role
   * chosen here is saved with them, so its failure is said here too.
   *
   * @experimental Settles with the Fonts screen.
   */
  issue?: string;
}

/** What the Fonts screen adds to the list it draws: where it opens. */
export interface FontsScreenProps extends FontsPanelProps {
  /**
   * Close the screen, back to Design, where it opens over the Design panel.
   * Absent where it is a page of its own, which has no "back".
   */
  onClose?: () => void;
  /**
   * The id of the heading that names the screen, where the page around it
   * draws one. Absent, the screen draws its own "Fonts" title.
   */
  labelledBy?: string;
}

/**
 * The one Fonts screen: the site's fonts, adding and removing them, under a
 * "Fonts" heading. Every way in mounts this, so the builder (over its Design
 * panel, from Design → Type or a font picker's "Manage fonts…") and the
 * admin's own Fonts page show the same screen and behave the same; the host
 * hands each the same writers.
 *
 * @param props - The list's inputs, and where the screen opens
 * @returns The screen
 */
export function FontsScreen({
  onClose,
  labelledBy,
  ...panel
}: FontsScreenProps): React.JSX.Element {
  const ownTitle = React.useId();
  const back = React.useRef<HTMLButtonElement>(null);
  // Opened over Design, the keyboard follows: the screen took the panel's
  // place, so focus left behind would be on nothing.
  const opensOver = onClose !== undefined && labelledBy === undefined;
  React.useEffect(() => {
    if (opensOver) back.current?.focus();
  }, [opensOver]);
  return (
    <section
      className="nx-fonts-screen"
      aria-labelledby={labelledBy ?? ownTitle}
      data-fonts-screen=""
    >
      {labelledBy === undefined ? (
        <div className="nx-fonts-screen__head">
          {onClose === undefined ? null : (
            <button
              ref={back}
              type="button"
              className="nx-vars__icon-button nx-fonts-screen__back"
              aria-label={`Back to ${EDITOR_WORDS.design}`}
              title={`Back to ${EDITOR_WORDS.design}`}
              onClick={onClose}
            >
              <ArrowLeft aria-hidden="true" size={16} />
            </button>
          )}
          <h2 className="nx-fonts-screen__title" id={ownTitle}>
            {EDITOR_WORDS.fonts}
          </h2>
        </div>
      ) : null}
      <FontsPanel {...panel} />
    </section>
  );
}

/**
 * The screen's name inside a sentence, from the editor's one catalogue of
 * them, so a rename of the tab moves its sentences with it.
 */
function words(): { fonts: string } {
  return { fonts: EDITOR_WORDS.fonts.toLowerCase() };
}

/** What the tab shows: the site's fonts, or the catalogue in their place. */
type View = { kind: "list" } | { kind: "catalogue"; query: string };

export function FontsPanel({
  faces,
  codeFaces = [],
  tokens,
  absence = "pending",
  readOnly = false,
  onOpenTokens,
  onAddFace,
  acceptFiles,
  onRemoveFamily,
  catalogue,
  usage,
  onTokensChange,
  suppliedText,
  // The rest is what a host's studio adds: its text styles and a failed save.
  ...studio
}: FontsPanelProps): React.JSX.Element {
  const [view, setView] = React.useState<View>({ kind: "list" });
  // The upload editor, open or not: held here so choosing a role for a font
  // just uploaded closes it.
  const [uploading, setUploading] = React.useState(false);
  const addButton = React.useRef<HTMLButtonElement>(null);
  const families = React.useMemo(
    () => (faces === undefined ? [] : siteFamilies(faces, codeFaces)),
    [faces, codeFaces]
  );
  const usesOf = useFamiliesUses(families, tokens, usage, studio.classes);
  // Asked once a font finishes adding, from the catalogue or a file.
  const useFor = useUseFor({
    tokens,
    faces,
    codeFaces,
    readOnly,
    onTokensChange,
    suppliedText,
    classes: studio.classes,
    onChosen: () => setUploading(false),
  });
  const question = (
    <UseForQuestion
      asked={useFor.asked}
      kept={useFor.kept}
      onAnswer={useFor.answer}
    />
  );

  if (faces === undefined) return <Unread absence={absence} />;

  if (view.kind === "catalogue" && catalogue !== undefined) {
    return (
      <>
        {question}
        <SaveIssue issue={studio.issue} />
        <FontCatalogueView
          catalogue={catalogue}
          initialQuery={view.query}
          onSite={families}
          onAdded={useFor.ask}
          onBack={() => backToList(setView, addButton)}
        />
      </>
    );
  }

  return (
    <FontsList
      families={families}
      question={question}
      uploading={uploading}
      setUploading={setUploading}
      faces={faces}
      codeFaces={codeFaces}
      tokens={tokens}
      readOnly={readOnly}
      issue={studio.issue}
      addButton={addButton}
      onOpenTokens={onOpenTokens}
      usesOf={usesOf}
      onTokensChange={onTokensChange}
      suppliedText={suppliedText}
      onRemoveFamily={removalDismissing(onRemoveFamily, useFor.dismiss)}
      onBrowse={browseOf(readOnly, catalogue, setView)}
      upload={uploadAsking(readOnly, onAddFace, acceptFiles, useFor.ask)}
    />
  );
}

/**
 * The host's removal, which stops asking how to use the family once it is
 * removed: answering then would make a font with no faces the site's own.
 */
function removalDismissing(
  onRemoveFamily: FontsPanelProps["onRemoveFamily"],
  dismiss: (family: string) => void
): FontsPanelProps["onRemoveFamily"] {
  if (onRemoveFamily === undefined) return undefined;
  return async family => {
    const refusal = await onRemoveFamily(family);
    if (refusal === undefined) dismiss(family.family);
    return refusal;
  };
}

/** Back from the catalogue, with focus where the catalogue was opened. */
function backToList(
  setView: (view: View) => void,
  addButton: React.RefObject<HTMLButtonElement | null>
): void {
  setView({ kind: "list" });
  requestAnimationFrame(() => addButton.current?.focus());
}

/** The way to the catalogue, or none for a role without the grant. */
function browseOf(
  readOnly: boolean,
  catalogue: FontCatalogue | undefined,
  setView: (view: View) => void
): ((query?: string) => void) | undefined {
  if (readOnly || catalogue === undefined) return undefined;
  return (query = "") => setView({ kind: "catalogue", query });
}

/** The list's upload, which asks how to use a font once its file is stored. */
type ListUpload = {
  onAddFace: (request: FontFaceUpload) => Promise<string | undefined>;
  acceptFiles: string | undefined;
};

/**
 * The upload the list offers, or none for a role without the grant or a host
 * without an upload: the host's own, asking how to use the font once stored.
 */
function uploadAsking(
  readOnly: boolean,
  onAddFace: FontsPanelProps["onAddFace"],
  acceptFiles: string | undefined,
  ask: (family: string) => void
): ListUpload | undefined {
  if (readOnly || onAddFace === undefined) return undefined;
  return {
    onAddFace: async request => {
      const refusal = await onAddFace(request);
      if (refusal === undefined) ask(request.family);
      return refusal;
    },
    acceptFiles,
  };
}

/**
 * The list view: "Add font", the font each job uses, then the installed
 * fonts in the admin's table.
 */
function FontsList({
  families,
  faces,
  codeFaces,
  tokens,
  readOnly,
  issue,
  addButton,
  onOpenTokens,
  usesOf,
  question,
  uploading,
  setUploading,
  onRemoveFamily,
  onBrowse,
  upload,
  onTokensChange,
  suppliedText,
}: {
  families: readonly SiteFamily[];
  /**
   * "Use <font> for", once a font finishes adding: in the upload editor
   * while it is open, which holds the rest of the screen inert, else at the
   * top of the list.
   */
  question: React.ReactNode;
  /** Whether the upload editor is open, held by the panel. */
  uploading: boolean;
  setUploading: (open: boolean) => void;
  faces: readonly FontFaceDef[];
  codeFaces: readonly FontFaceDef[];
  tokens: SiteTokenSet | undefined;
  readOnly: boolean;
  issue: string | undefined;
  addButton: React.RefObject<HTMLButtonElement | null>;
  onOpenTokens: (() => void) | undefined;
  /** Where each family is used, by its key. */
  usesOf: (key: string) => FamilyUsesHere;
  onRemoveFamily: FontsPanelProps["onRemoveFamily"];
  onBrowse: ((query?: string) => void) | undefined;
  upload: ListUpload | undefined;
  onTokensChange: FontsPanelProps["onTokensChange"];
  suppliedText: FontsPanelProps["suppliedText"];
}): React.JSX.Element {
  // The bar "Add font" is on, which the upload editor opens beside.
  const bar = React.useRef<HTMLDivElement>(null);
  // Where focus goes once a removed font's row is gone and there is no
  // "Add font" to take it: the list itself, rather than nothing.
  const list = React.useRef<HTMLDivElement>(null);
  const openUpload =
    upload === undefined ? undefined : () => setUploading(true);

  return (
    <div
      ref={list}
      tabIndex={-1}
      className="nx-vars nx-fonts"
      data-read-only={readOnly ? "" : undefined}
    >
      <div className="nx-vars__body">
        <Popover open={uploading} onOpenChange={setUploading} modal>
          <div className="nx-fonts__bar" ref={bar}>
            <BesidePanelAnchor row={bar} />
            <AddFontMenu
              trigger={addButton}
              onBrowse={onBrowse}
              onUpload={openUpload}
            />
          </div>
          <UploadEditor upload={upload} question={question} />
        </Popover>
        {uploading ? null : question}
        <ListNotes readOnly={readOnly} issue={issue} />
        <FontJobs
          tokens={tokens}
          faces={faces}
          fromCode={codeFaces}
          onChange={readOnly ? undefined : onTokensChange}
          supplied={suppliedText}
        />
        {families.length === 0 ? (
          <NoFonts onBrowse={onBrowse} onUpload={openUpload} />
        ) : (
          <FontTable
            families={families}
            usesOf={usesOf}
            readOnly={readOnly}
            onRemoveFamily={onRemoveFamily}
            onOpenTokens={onOpenTokens}
            onRemoved={() => (addButton.current ?? list.current)?.focus()}
          />
        )}
        <p className="nx-vars__note nx-fonts__privacy">
          Fonts are stored on your site. Visitors&rsquo; browsers never contact
          Google.
        </p>
      </div>
    </div>
  );
}

/**
 * The upload editor beside the panel, with "Use <font> for" at its top once
 * a file is stored; nothing for a host without an upload.
 */
function UploadEditor({
  upload,
  question,
}: {
  upload: ListUpload | undefined;
  question: React.ReactNode;
}): React.JSX.Element | null {
  if (upload === undefined) return null;
  return (
    <BesidePanelContent
      className="nx-vars-editor"
      aria-label="Upload a font file"
    >
      {question}
      <FontUploadEditor
        onAddFace={upload.onAddFace}
        acceptFiles={upload.acceptFiles}
      />
    </BesidePanelContent>
  );
}

/**
 * What a role without the grant is told above the list, and a save of the
 * site's variables that failed, as the Variables tab says it.
 */
function ListNotes({
  readOnly,
  issue,
}: {
  readOnly: boolean;
  issue: string | undefined;
}): React.JSX.Element {
  return (
    <>
      {readOnly ? (
        <p className="nx-vars__note">
          {`You can view the site’s ${words().fonts} but not change them.`}
        </p>
      ) : null}
      <SaveIssue issue={issue} />
    </>
  );
}

/**
 * A save of the site's variables that failed, as the Variables tab says it:
 * in the list and in the catalogue, wherever a role was chosen.
 */
function SaveIssue({
  issue,
}: {
  issue: string | undefined;
}): React.JSX.Element | null {
  if (issue === undefined) return null;
  return (
    <p className="nx-vars__alert" role="alert">
      {issue}
    </p>
  );
}

/** What shows while the fonts are being read, or after a read failed. */
function Unread({
  absence,
}: {
  absence: "pending" | "failed";
}): React.JSX.Element {
  const failed = absence === "failed";
  const { fonts } = words();
  return (
    <div className="nx-vars nx-fonts">
      <div className="nx-vars__body">
        <p
          className={failed ? "nx-vars__alert" : "nx-vars__note"}
          role={failed ? "alert" : "status"}
        >
          {failed
            ? `This site’s ${fonts} could not be read, so none can be shown or changed. Reload to try again.`
            : `Reading this site’s ${fonts}…`}
        </p>
      </div>
    </div>
  );
}

/**
 * "Add font": a menu of the ways a font can be added, or nothing where there
 * is none.
 */
function AddFontMenu({
  trigger,
  onBrowse,
  onUpload,
}: {
  trigger: React.RefObject<HTMLButtonElement | null>;
  /** Open the catalogue, on no search. */
  onBrowse: ((query?: string) => void) | undefined;
  onUpload: (() => void) | undefined;
}): React.JSX.Element | null {
  // Set while a choice opens something else, so the menu does not hand focus
  // back to its button and close what was just opened.
  const handingOff = React.useRef(false);
  if (onBrowse === undefined && onUpload === undefined) return null;
  const choose = (action: () => void) => () => {
    handingOff.current = true;
    action();
  };
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          size="sm"
          className="nx-fonts__add"
        >
          Add font
          <ChevronDown aria-hidden="true" size={14} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="nx-vars__menu"
        onCloseAutoFocus={event => {
          if (handingOff.current) event.preventDefault();
          handingOff.current = false;
        }}
      >
        {onBrowse === undefined ? null : (
          <DropdownMenuItem onSelect={choose(() => onBrowse())}>
            From Google Fonts
          </DropdownMenuItem>
        )}
        {onUpload === undefined ? null : (
          <DropdownMenuItem onSelect={choose(onUpload)}>
            Upload a font file
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What a site with no fonts is told, with both ways to add one. */
function NoFonts({
  onBrowse,
  onUpload,
}: {
  onBrowse: ((query?: string) => void) | undefined;
  onUpload: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <p className="nx-vars__empty">
      {`No ${words().fonts} on this site yet, so pages use the system font.`}
      {onBrowse === undefined ? null : (
        <button
          type="button"
          className="nx-vars__link"
          onClick={() => onBrowse()}
        >
          Add from Google Fonts
        </button>
      )}
      {onUpload === undefined ? null : (
        <button type="button" className="nx-vars__link" onClick={onUpload}>
          Upload a font file
        </button>
      )}
    </p>
  );
}
