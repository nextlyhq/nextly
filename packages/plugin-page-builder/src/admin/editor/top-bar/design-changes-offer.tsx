"use client";

/**
 * Publishing a page while design changes wait to be published: the page's
 * Publish offers to publish them too, naming each with its old and new value.
 *
 * Asked from the document's before-action hook, right before the page goes
 * live (`beforeGoingLive`), so every way of publishing asks it: the page
 * editor's top bar, the entry form's Publish, their menus, the shortcut, a
 * plugin's `run`. Drawn once per document as a companion of its blocks field
 * (`registerFieldTypeCompanion`), whichever view is open. Asked only of someone who may
 * publish design changes, and only while some wait, read fresh once every
 * Design save still held for the author's pause is written.
 *
 * "Publish without them" leads: design changes reach every page, so they go
 * live only when asked for, never on Enter. "Publish them too"
 * publishes them first, as listed; where someone changed one since, nothing
 * is published, the page included, and the refusal says who. Cancel or Esc
 * calls the publish off.
 *
 * @module admin/editor/top-bar/design-changes-offer
 */
import {
  useBeforeDocumentAction,
  usePluginClientConfig,
} from "@nextlyhq/plugin-sdk/admin";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@nextlyhq/ui";
import * as React from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import { readSiteStyleRecord } from "../../../site-style-record";
import { PUBLISHING_ACTIONS } from "../../publishing-actions";
import {
  useDesignChanges,
  type DesignChangeItem,
  type DesignChanges,
} from "../design/design-changes";
import { DesignChangeText } from "../design/publish-design-changes";

/** The words the offer says, in one place for its tests. */
export const DESIGN_CHANGES_OFFER_WORDS = {
  title: (count: number): string =>
    count === 1
      ? "Publish the design change too?"
      : `Publish the ${String(count)} design changes too?`,
  description:
    "These site-wide design changes aren't published. Until they are, visitors see every page with the published design.",
  cancel: "Cancel",
  without: "Publish without them",
  with: "Publish them too",
} as const;

/** The author's answer. */
type OfferChoice = "with" | "without" | "cancel";

/**
 * The offer over a given set of changes, asked before every publish while
 * mounted inside a document editor; drawn by tests as it is.
 */
export function DesignChangesOfferFor({
  changes,
}: {
  changes: DesignChanges;
}): React.JSX.Element {
  const latest = React.useRef(changes);
  React.useEffect(() => {
    latest.current = changes;
  });
  const [question, setQuestion] = React.useState<{
    readonly items: readonly DesignChangeItem[];
    readonly answer: (choice: OfferChoice) => void;
  } | null>(null);

  const ask = React.useCallback(
    async (items: readonly DesignChangeItem[]): Promise<OfferChoice> => {
      const choice = await new Promise<OfferChoice>(answer => {
        setQuestion({ items, answer });
      });
      setQuestion(null);
      return choice;
    },
    []
  );

  useBeforeDocumentAction((action, store) => {
    if (!PUBLISHING_ACTIONS.has(action)) return;
    if (!latest.current.mayChange) return;
    store.beforeGoingLive(async live => {
      // Nothing goes live for a store a failed write will refuse.
      if (!(await live.writesSettled())) return;
      // Read once every held Design save is written, so the offer names the
      // edit just made.
      const items = await latest.current.settle();
      if (items.length === 0) return;
      const choice = await ask(items);
      if (choice === "cancel") {
        throw new DOMException("Publishing was cancelled.", "AbortError");
      }
      // Published first, as listed: a refusal publishes nothing, the page
      // included, and says who changed what. The page's own writes are asked
      // again after the answer: one that failed meanwhile stops the page,
      // and nothing goes live without it.
      if (choice === "with") {
        if (!(await live.writesSettled())) return;
        await latest.current.publish(items);
      }
    });
  });

  return (
    <AlertDialog
      open={question !== null}
      onOpenChange={open => {
        if (!open) question?.answer("cancel");
      }}
    >
      <AlertDialogContent className="nx-pb-design-changes__offer">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {DESIGN_CHANGES_OFFER_WORDS.title(question?.items.length ?? 0)}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {DESIGN_CHANGES_OFFER_WORDS.description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="nx-pb-design-changes__rows">
          {(question?.items ?? []).map(item => (
            <li
              key={item.key}
              className="nx-pb-design-changes__row"
              data-design-change={item.key}
            >
              <DesignChangeText item={item} />
            </li>
          ))}
        </ul>
        <AlertDialogFooter className="nx-pb-design-changes__footer">
          {/* The dialog's own cancel, so it takes the first focus: Enter
              never publishes. */}
          <AlertDialogCancel>
            {DESIGN_CHANGES_OFFER_WORDS.cancel}
          </AlertDialogCancel>
          <Button
            type="button"
            variant="outline"
            onClick={() => question?.answer("with")}
          >
            {DESIGN_CHANGES_OFFER_WORDS.with}
          </Button>
          <Button type="button" onClick={() => question?.answer("without")}>
            {DESIGN_CHANGES_OFFER_WORDS.without}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The offer, over the editor's read of the site style and the code's tier. */
export function DesignChangesOffer(): React.JSX.Element {
  const clientConfig = usePluginClientConfig(PAGE_BUILDER_PLUGIN_NAME);
  const defaults = React.useMemo(
    () => readSiteStyleRecord(clientConfig?.siteStyle),
    [clientConfig]
  );
  // Read only as a page is published (`settle`): opening an entry reads
  // nothing of the site's design.
  return (
    <DesignChangesOfferFor
      changes={useDesignChanges(defaults, { readOnMount: false })}
    />
  );
}
