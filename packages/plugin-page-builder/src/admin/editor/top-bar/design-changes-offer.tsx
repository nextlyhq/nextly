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
 * The changes to the shared styles the page itself draws with, and the
 * changes they need (`pageStyleItems`), are not offered here: the page's
 * own publish question names them, leading with publishing them, since
 * without them the page's blocks go live unstyled (`publish-offer`). This
 * companion lends that question how to read and publish them
 * (`page-style-question`), and offers the rest.
 *
 * Where the page's question asks for the document, it asks this one too,
 * after its own, through what this lends, and publishes every design change
 * chosen in both once both are answered: cancelling either publishes none.
 * It leaves out exactly the changes the page's question named, as that
 * question tells it, rather than working them out again here: a change the
 * page's question could not name, its read having failed, is offered here.
 * This asks on its own only where no page's question does.
 *
 * @module admin/editor/top-bar/design-changes-offer
 */
import {
  useBeforeDocumentAction,
  useDocumentLocale,
  usePluginClientConfig,
  type FieldTypeCompanionProps,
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
import { definitionsFor } from "../../component-definitions";
import { readDocumentLimits } from "../../page-render-inputs";
import {
  lendOtherDesignChanges,
  lendPageStyleReader,
  pageSourceOf,
  type OtherDesignChanges,
} from "../../page-style-question";
import { PUBLISHING_ACTIONS } from "../../publishing-actions";
import {
  useDesignChanges,
  type DesignChangeItem,
  type DesignChanges,
} from "../design/design-changes";
import { changedStyles, pageStyleChanges } from "../design/page-style-changes";
import { DesignChangeText } from "../design/publish-design-changes";
import { documentFrom } from "../mount/stored-document";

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
 * mounted inside a document editor; drawn by tests as it is. Given the
 * document's form (`control`), it lends its question to the page's, which
 * asks it after its own where it asks.
 */
export function DesignChangesOfferFor({
  changes,
  control,
}: {
  changes: DesignChanges;
  control?: object;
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

  // The question, answered with the changes chosen: asked only of someone
  // who may publish design changes, and only while some wait, read once
  // every held Design save is written, so it names the edit just made. The
  // changes the page's question named (`asked`) are left to it: offered
  // here too, they would be asked about twice, each leading the other way.
  const askOthers = React.useCallback(
    async (asked: readonly DesignChangeItem[]): Promise<OtherDesignChanges> => {
      const { mayChange, settle, publish } = latest.current;
      const none = { items: [], publish };
      if (!mayChange) return none;
      const named = new Set(asked.map(item => item.key));
      const items = (await settle()).filter(item => !named.has(item.key));
      if (items.length === 0) return none;
      const choice = await ask(items);
      if (choice === "cancel") {
        throw new DOMException("Publishing was cancelled.", "AbortError");
      }
      return { items: choice === "with" ? items : [], publish };
    },
    [ask]
  );
  React.useEffect(
    () =>
      control === undefined
        ? undefined
        : lendOtherDesignChanges(control, { ask: askOthers }),
    [control, askOthers]
  );

  useBeforeDocumentAction((action, store) => {
    if (!PUBLISHING_ACTIONS.has(action)) return;
    // The page's question asks this one after its own, and publishes both.
    if (control !== undefined && pageSourceOf(control) !== undefined) return;
    store.beforeGoingLive(async live => {
      // Nothing goes live for a store a failed write will refuse.
      if (!(await live.writesSettled())) return;
      // Asked on its own: no page's question named any change.
      const chosen = await askOthers([]);
      if (chosen.items.length === 0) return;
      // Published first, as listed: a refusal publishes nothing, the page
      // included, and says who changed what. The page's own writes are asked
      // again after the answer: one that failed meanwhile stops the page,
      // and nothing goes live without it.
      if (!(await live.writesSettled())) return;
      await chosen.publish(chosen.items);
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

/**
 * The offer, over the editor's read of the site style and the code's tier,
 * for the document whose form is `control`. Outside a form, nothing is lent
 * and every waiting change is offered.
 */
export function DesignChangesOffer({
  control,
}: Partial<FieldTypeCompanionProps>): React.JSX.Element {
  const clientConfig = usePluginClientConfig(PAGE_BUILDER_PLUGIN_NAME);
  const defaults = React.useMemo(
    () => readSiteStyleRecord(clientConfig?.siteStyle),
    [clientConfig]
  );
  const limits = React.useMemo(
    () => readDocumentLimits(clientConfig),
    [clientConfig]
  );
  // Read only as a page is published (`settle`): opening an entry reads
  // nothing of the site's design.
  const changes = useDesignChanges(defaults, { readOnMount: false });
  const locale = useDocumentLocale()?.code ?? undefined;
  const latest = React.useRef({ changes, limits, locale });
  React.useEffect(() => {
    latest.current = { changes, limits, locale };
  });
  // The page's publish question reads the changes to the styles its
  // documents draw with through this, as they are when it asks.
  React.useEffect(() => {
    if (control === undefined) return undefined;
    return lendPageStyleReader(control, {
      read: async (documents, components) => {
        const now = latest.current;
        const settled = await now.changes.settleWithClasses();
        // The components are read only where a style waits, and only those a
        // field on screen has not read already.
        const drawnWith =
          changedStyles(settled).length === 0
            ? components
            : await definitionsFor(
                documents.map(value => documentFrom(value)),
                components,
                {
                  maxNodes: now.limits.maxNodes,
                  locale: now.locale,
                }
              );
        return {
          ...pageStyleChanges(settled, documents, drawnWith, now.limits),
          mayPublish: now.changes.mayChange,
          publish: items => latest.current.changes.publish(items),
        };
      },
    });
  }, [control]);
  return (
    <DesignChangesOfferFor
      changes={changes}
      {...(control === undefined ? {} : { control })}
    />
  );
}
