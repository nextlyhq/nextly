"use client";

/**
 * The Add panel as the editor draws it, with this site's saved sections read
 * when it opens, and how a library read's state is said in a panel.
 *
 * @module admin/editor/panels/insert-panel-with-library
 */
import type { SavedPattern } from "@nextlyhq/builder";
import { InsertPanel, type LibraryTierState } from "@nextlyhq/builder/shell";
import { useMemo } from "react";

import type { ComponentLibraryRead } from "../../component-library-client";
import {
  usePatternLibrary,
  type LibraryReadState,
} from "../../pattern-library-client";

import {
  useSectionPictures,
  type SectionPictureInputs,
} from "./section-pictures";

/**
 * The insert panel, with this site's saved patterns.
 *
 * A component of its own so the library is read WHEN THE PANEL OPENS. The shell
 * calls `renderPanel` only for the panel that is open and keys it by which one,
 * so this mounts on the way in and unmounts on the way out — where reading in
 * the editor's own body fetched every saved pattern on every editor mount, for
 * authors who never visit Insert.
 *
 * It also settles the freshness question at the right moment. Patterns are
 * created and published through the ordinary collection screens, which know
 * nothing about this route, so there is nothing to invalidate this cache on a
 * write; opening the panel is exactly when an author expects to see what they
 * just saved.
 *
 * The panel itself stays a pure surface over what it is given. It takes a
 * registry and a list, and asking for its own data would make every host that
 * renders it depend on this plugin's route.
 */
export function InsertPanelWithLibrary({
  components,
  offerablePatterns,
  pictures,
  ...props
}: {
  editor: React.ComponentProps<typeof InsertPanel>["editor"];
  categoryOrder: React.ComponentProps<typeof InsertPanel>["categoryOrder"];
  blockOrder: React.ComponentProps<typeof InsertPanel>["blockOrder"];
  beginInsertDrag: React.ComponentProps<typeof InsertPanel>["beginInsertDrag"];
  /** Told of each block added, by a click or a drop. */
  onInsert?: React.ComponentProps<typeof InsertPanel>["onInsert"];
  /** The container to add inside, when its "+" asked for it. */
  inside?: string;
  /** The block to add right after, when the "+" in the gap below it asked. */
  after?: string;
  /** Any other place chosen by position, carried from the in-place picker. */
  at?: React.ComponentProps<typeof InsertPanel>["at"];
  /** The blocks the field accepts, where it names them. */
  definitions?: React.ComponentProps<typeof InsertPanel>["definitions"];
  /** Opens Components on a search, from the line a search here shows. */
  onOpenComponents?: React.ComponentProps<
    typeof InsertPanel
  >["onOpenComponents"];
  /** The empty Sections tab's first step: the block verbs, and Open Layers. */
  firstStep?: React.ComponentProps<typeof InsertPanel>["firstStep"];
  /** Whether this author may save sections, which the empty tab teaches. */
  mayCreatePattern?: boolean;
  /** A canvas press still to answer, and where to say it was answered. */
  summoned: React.ComponentProps<typeof InsertPanel>["summoned"];
  onSummoned: React.ComponentProps<typeof InsertPanel>["onSummoned"];
  /**
   * The component tier, read by the EDITOR rather than here.
   *
   * The canvas needs the same definitions to draw an instance, and it needs
   * them whether or not this panel is ever opened — so the editor makes that
   * read once and hands it down WHOLE: the list the tiles are built from, the
   * lookup the canvas resolves against — so a tile's roots are the roots the
   * canvas will draw — and where the read stands, which the panel says.
   */
  components: ComponentLibraryRead;
  /**
   * The patterns this edit may offer, out of the rows read HERE.
   *
   * A pattern can place a component, so editing a component has to leave out
   * the patterns that reach it — the same question the component tier is
   * filtered by, and it needs the same graph. That graph and the facts it is
   * asked against belong to the editor above, and the rows belong here, so
   * the rule comes down and is applied where the rows are.
   */
  offerablePatterns: (
    patterns: readonly SavedPattern[]
  ) => readonly SavedPattern[];
  /**
   * What a saved section's picture is drawn with, beside the component
   * definitions above: the site's style as the canvas draws with it, the mode
   * the canvas is previewed in, and the editor's picture session.
   */
  pictures: Omit<SectionPictureInputs, "definitions">;
}): React.JSX.Element {
  const library = usePatternLibrary();
  const renderPicture = useSectionPictures({
    ...pictures,
    definitions: components.definitions,
  });
  const patterns = useMemo(
    () => offerablePatterns(library.patterns),
    [offerablePatterns, library.patterns]
  );
  return (
    <InsertPanel
      {...props}
      patterns={patterns}
      renderPicture={renderPicture}
      components={components.components}
      componentDefinitions={components.definitions}
      library={{
        patterns: tierStateOf(library),
        components: tierStateOf(components),
        // The Sections tab counts the saved sections once they are read.
        patternsReading: library.state === "pending",
        // Both reads asked again: the panel offers one retry, and a tier that
        // was fine is refetched at no cost the author can see.
        retry: () => {
          library.retry();
          components.retry();
        },
      }}
    />
  );
}

/**
 * One tier's state as the panel says it, from the two facts a read carries.
 *
 * `unavailable` first, for the reason both reads name it first; then cut; and
 * a read still in flight is `ready` — an empty tier that will fill in a moment
 * is not one to explain.
 */
export function tierStateOf(read: {
  state: LibraryReadState;
  truncated: boolean;
}): LibraryTierState {
  if (read.state === "unavailable") return "unavailable";
  // A failed refresh before a cut: the answer the cut describes is the one
  // the retry replaces, and a library reloaded whole is reported cut again.
  if (read.state === "stale") return "stale";
  return read.truncated ? "cut" : "ready";
}
