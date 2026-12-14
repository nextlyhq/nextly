/**
 * What the template actions share: the context they run with, the reads of a
 * stored template and an entry as the caller, and the answers and refusals
 * every action gives in one shape. Split out of the actions route so each
 * area of the actions keeps its own file; the route re-exports what it
 * published before.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/template-action-kit
 */
import {
  getCachedNextly,
  NextlyError,
  readableTitleText,
  type PluginCollectionTransaction,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

import {
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
} from "../collections/templates";
import {
  asCaller,
  readOrNull,
  type ActionAnswer,
  type CompositionRouteContext,
} from "../composition-route-kit";
import { titleFieldIn } from "../entries-route";
import { JUDGEMENT_CONTEXT, judgeInTransaction } from "../judged-writes";
import { readingAsUser } from "../library-route";

import { isAlternate } from "./entry-designs";
import type {
  TemplateAction,
  TemplateActionResult,
  TemplateSummary,
} from "./template-actions-contract";
import { storedAddressOf, TEMPLATE_ADDRESS_FIELD } from "./template-routing";

/** The context the template actions run with. */
export type TemplateActionsContext = CompositionRouteContext & {
  services: {
    collections: Pick<
      PluginRouteContext["services"]["collections"],
      "getCollection" | "deleteEntry" | "deleteEntryInTransaction"
    >;
  };
};

/**
 * The where filter the Direct API's `find` takes, read off the plugin SDK's
 * own handle to it, so the plugin names no core query type.
 */
export type FindWhere = NonNullable<
  Parameters<Awaited<ReturnType<typeof getCachedNextly>>["find"]>[0]["where"]
>;

/** One stored template found as the system, in any state, or `null`. */
export async function templateWhere(
  templates: string,
  where: FindWhere,
  status: "all" | "published"
): Promise<Record<string, unknown> | null> {
  const found = await (
    await getCachedNextly()
  ).find({
    collection: templates,
    where,
    limit: 1,
    overrideAccess: true,
    status,
    depth: 0,
  });
  return recordOf(found.items[0]);
}

/**
 * The entry `id` of `collection` as the caller may read it, with its id and
 * `titleField` alone, or null where the caller may not.
 */
export async function entryAsCaller(
  ctx: TemplateActionsContext,
  collection: string,
  id: string,
  titleField: string | null
): Promise<Record<string, unknown> | null> {
  return recordOf(
    await readOrNull(async () =>
      (await getCachedNextly()).findByID({
        collection,
        id,
        ...(await readingAsUser(ctx)),
        status: "all",
        depth: 0,
        select:
          titleField === null ? { id: true } : { id: true, [titleField]: true },
      })
    )
  );
}

/** The field `collection` names its entries by, or "title" where it says none. */
export async function titleFieldOf(
  ctx: TemplateActionsContext,
  collection: string
): Promise<string> {
  const record = recordOf(
    await readOrNull(() =>
      ctx.services.collections.getCollection(collection, undefined as never)
    )
  );
  return record === null ? "title" : (titleFieldIn(record)?.name ?? "title");
}

/**
 * An own design's default name: its entry's title, read from `field`, or
 * the entry's id where it has none.
 */
export function entryTitle(
  entry: Record<string, unknown>,
  field: string | null,
  id: string
): string {
  const title =
    (field === null ? undefined : readableTitleText(entry[field])) ?? id;
  return cutToTitleLength(title, TITLE_MAX).trimEnd();
}

/**
 * `text` cut to at most `max` UTF-16 code units, the length a text field's
 * `maxLength` counts (a string's `length`), so a derived title always passes
 * the title field's own check. A character outside the Basic Multilingual
 * Plane, an emoji, takes two units; a cut that would split one keeps neither
 * half, so the title never ends in half a character.
 */
export function cutToTitleLength(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  // A high surrogate as the last unit kept: its low half is past the cut.
  const end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
  return text.slice(0, end);
}

/** A dry run's answer: the template as it would be stored, or why not. */
export function dryRunAnswer(
  kind: TemplateAction["kind"],
  template: TemplateSummary,
  refusals: readonly string[],
  by: TemplateActionResult["by"]
): ActionAnswer<TemplateActionResult> {
  return {
    message:
      refusals.length === 0
        ? "Nothing was written: this is what the action would do."
        : "Nothing was written: the site would refuse this action.",
    item: { dryRun: true, kind, template, refusals, by },
  };
}

/** Every message a refusal carries, in the words it gave them. */
export function refusalMessages(error: NextlyError): string[] {
  const listed = recordOf(error.publicData)?.errors;
  const messages = Array.isArray(listed)
    ? listed
        .map(item => recordOf(item)?.message)
        .filter((message): message is string => typeof message === "string")
    : [];
  return messages.length > 0 ? messages : [error.publicMessage];
}

/** A template's address as stored, or as asked where the row holds none. */
function summaryAddress(
  stored: Record<string, unknown> | null,
  asked: TemplateSummary
): string | null | undefined {
  return stored !== null && TEMPLATE_ADDRESS_FIELD in stored
    ? storedAddressOf(stored[TEMPLATE_ADDRESS_FIELD])
    : asked.address;
}

/**
 * A template as the write stored it, or would have: its row's own values
 * where it has them, after every hook, and what was asked where it has not.
 */
export function summaryOf(
  row: unknown,
  asked: TemplateSummary
): TemplateSummary {
  const stored = recordOf(row);
  const id = idOf(stored);
  const title = stored?.title;
  // An own design names no collection; it is reported under its entry's,
  // and an alternate under the collection it is an alternate of.
  const collection =
    stringOf(stored?.[TEMPLATE_COLLECTION_FIELD]) ??
    stringOf(stored?.[TEMPLATE_ALTERNATE_OF_FIELD]) ??
    stored?.[TEMPLATE_ENTRY_COLLECTION_FIELD];
  const alternate =
    stored === null ? asked.alternate === true : isAlternate(stored);
  const entry = stored?.[TEMPLATE_ENTRY_ID_FIELD];
  const status = stored?.status;
  const address = summaryAddress(stored, asked);
  return {
    ...(id === undefined
      ? asked.id === undefined
        ? {}
        : { id: asked.id }
      : { id }),
    title: typeof title === "string" ? title : asked.title,
    collection: typeof collection === "string" ? collection : asked.collection,
    ...(typeof entry === "string"
      ? { entry }
      : asked.entry === undefined
        ? {}
        : { entry: asked.entry }),
    status:
      status === "published" || status === "draft" ? status : asked.status,
    ...(address === undefined ? {} : { address }),
    ...(alternate ? { alternate: true as const } : {}),
  };
}

/** The longest title a template action takes or makes. */
export const TITLE_MAX = 255;

/** A refusal of the action as a whole, with the reasons given. */
export function refusedAction(messages: readonly string[]): NextlyError {
  return new NextlyError({
    code: "BUSINESS_RULE_VIOLATION",
    publicMessage:
      "The action cannot be applied as it stands. Nothing was written.",
    publicData: {
      errors: messages.map(message => ({
        path: "action",
        code: "REFUSED",
        message,
      })),
    },
    logMessage: "Refused a template action",
    logContext: { reason: "template-action-refused" },
  });
}

export function idOf(item: unknown): string | undefined {
  const id = recordOf(item)?.id;
  return typeof id === "string" || typeof id === "number"
    ? String(id)
    : undefined;
}

/** A non-empty text value, or null. */
export function stringOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Whether the template `id` of `templates` has a published version, read as
 * the system: a fact of the template the caller is publishing, which tells a
 * first publish from a later one.
 */
export async function everPublished(
  templates: string,
  id: string
): Promise<boolean> {
  return (
    recordOf(
      await readOrNull(async () =>
        (await getCachedNextly()).findByID({
          collection: templates,
          id,
          overrideAccess: true,
          status: "published",
          depth: 0,
          select: { id: true },
        })
      )
    ) !== null
  );
}

export function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * What the site would refuse a delete of template `id` for, in its own
 * words, from the delete made as the caller and rolled back; none where it
 * would accept it.
 */
export async function deleteRefusals(
  ctx: TemplateActionsContext,
  templates: string,
  id: string
): Promise<readonly string[]> {
  const collections = ctx.services.collections;
  const judged = await judgeInTransaction(
    run => collections.withTransaction(run),
    (tx: PluginCollectionTransaction) =>
      collections.deleteEntryInTransaction(tx, templates, id, {
        ...asCaller(ctx),
        context: { [JUDGEMENT_CONTEXT]: true },
      })
  );
  return judged.refusal === null ? [] : judged.refusal.messages;
}
