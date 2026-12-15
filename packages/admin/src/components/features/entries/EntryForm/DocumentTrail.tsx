"use client";

/**
 * The trail an open document puts in the admin's top bar: Content, then its
 * collection's list or Singles, then the document. A collection a plugin
 * lists in its own menu entry starts at that entry instead, as its list does.
 *
 * Built here, by the editor, rather than by the top bar from the route: the
 * editor is what knows the collection's labels and the title as it is typed,
 * and the top bar stays a slot that draws whatever the page on screen says.
 *
 * @module components/features/entries/EntryForm/DocumentTrail
 */

import { readableTitleText } from "nextly/config";
import { useWatch, type Control } from "react-hook-form";

import {
  useHeaderTrail,
  type HeaderTrailValue,
} from "@admin/components/layout/header/HeaderTrail";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import { useCollectionTrailRoot } from "@admin/hooks/useCollectionTrailRoot";
import { labelInSentence } from "@admin/lib/collection-label";
import { contentLeaving } from "@admin/lib/content-address";
import {
  trailStartSteps,
  type TrailRoot,
} from "@admin/lib/navigation/collection-trail-root";

import { UNTITLED } from "../entry-title";

/** What a document's trail is built from. */
type DocumentTrailInput =
  | {
      kind: "entry";
      collectionSlug: string;
      pluralLabel: string;
      singularLabel: string;
      mode: "create" | "edit";
      /** The title field's value, whatever its type. */
      title: unknown;
    }
  | {
      kind: "single";
      /** The Single's slug, named as the one being left on the way to Content. */
      slug: string;
      /** The Single's own label, said where its title is empty. */
      label: string;
      title: unknown;
    };

/**
 * The trail for a document.
 *
 * "Content" leads where a click on Content opens. A Single's names it as the
 * one being left, since Content may otherwise open that same Single, its
 * reader's last list: the trail would lead back where it starts. A Single
 * sits in Content with no page of Singles between, so its trail is Content
 * and itself. A document being created
 * is called "New <singular>" whatever has been typed, since it is not that
 * document yet; one with no readable title is "Untitled", as its title field
 * says.
 */
function documentTrail(
  input: DocumentTrailInput,
  root: TrailRoot | undefined
): HeaderTrailValue {
  const title = readableTitleText(input.title);
  if (input.kind === "single") {
    return {
      steps: [{ label: "Content", href: contentLeaving(input.slug) }],
      current: title ?? (input.label || UNTITLED),
    };
  }
  return {
    steps: [
      ...trailStartSteps(root, input.pluralLabel, {
        label: "Content",
        href: ROUTES.CONTENT,
      }),
      {
        label: input.pluralLabel,
        href: buildRoute(ROUTES.COLLECTION_ENTRIES, {
          slug: input.collectionSlug,
        }),
      },
    ],
    current:
      input.mode === "create"
        ? `New ${labelInSentence(input.singularLabel)}`
        : (title ?? UNTITLED),
  };
}

type WithoutTitle<T> = T extends unknown ? Omit<T, "title"> : never;

export type DocumentTrailProps = WithoutTitle<DocumentTrailInput> & {
  /**
   * Whether the editor is laid out for a phone by its own width (its panel a
   * sheet, `document-panel-mode`): the trail is then the way back alone.
   */
  compact?: boolean;
  /** The form holding the title, which the trail follows as it is typed. */
  control: Control<Record<string, unknown>>;
  titleName: string;
};

/**
 * Registers the open document's trail with the top bar. Renders nothing: the
 * trail is drawn by the bar, and is withdrawn when the editor unmounts.
 */
export function DocumentTrail({
  control,
  titleName,
  compact = false,
  ...input
}: DocumentTrailProps): null {
  const title: unknown = useWatch({ control, name: titleName });
  const root = useCollectionTrailRoot(
    input.kind === "entry" ? input.collectionSlug : undefined
  );
  useHeaderTrail({ ...documentTrail({ ...input, title }, root), compact });
  return null;
}
