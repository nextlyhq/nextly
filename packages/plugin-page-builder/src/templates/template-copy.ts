/**
 * A copy of a collection template, as the entry duplicate makes it: an
 * alternate of the collection its source draws, which that collection's
 * entries may pick, under the first name none of the collection's templates
 * has, as a draft with no address, default role or entry of its own.
 *
 * The core's duplicate leaves every unique value out of the copy (a
 * template's collection, its address and its entry are each unique), so
 * without this the copy would name no collection at all and the guard would
 * refuse it. A collection has one default template and one address, so a copy
 * never takes either: like a page copied in a site builder, it is a further
 * design beside the original, ready to rename and edit.
 *
 * Asked only of a create the core marks as a copy of a template
 * (`copiedFrom`), which it sets from its own read of the source and never from
 * what a caller sends.
 *
 * @module templates/template-copy
 */
import { copyValue, firstFreeCopyValue } from "@nextlyhq/plugin-sdk";

import {
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
  TEMPLATE_FORKED_FROM_FIELD,
} from "../collections/templates";

import { templateCollectionOf } from "./entry-designs";
import { recordOf } from "./template-action-kit";
import {
  nameKeyOf,
  namedCollection,
  type CollectionTemplatesRead,
} from "./template-guard";
import { TEMPLATE_ADDRESS_FIELD } from "./template-routing";

/** What the copy hook is built with. */
export interface TemplateCopySetup {
  /** The RESOLVED templates slug: a host may rename it. */
  readonly templatesCollection: string;
  /** Template `id` as stored, read as the system in any state, or null. */
  readonly storedTemplate: (
    id: string
  ) => Promise<Record<string, unknown> | null>;
  /** A collection's templates, its default and its alternates, by name. */
  readonly templatesOf: CollectionTemplatesRead;
}

/** The hook registration the copy needs, as the plugin's context offers it. */
export interface TemplateCopyHooks {
  on(
    type: string,
    collection: string,
    handler: (context: unknown) => unknown
  ): void;
}

/** A stored template's name, as a copy's is made from it. */
function sourceTitle(source: Readonly<Record<string, unknown>>): string {
  const title = typeof source.title === "string" ? source.title.trim() : "";
  return title === "" ? "Untitled" : title;
}

/**
 * The data a copy of `source` is created with: `data` made an alternate of
 * the collection `source` draws (a default's or an alternate's collection, or
 * the entry's collection for an entry's own design), with no default role,
 * address or entry, named with the first free copy of the source's name
 * unless the caller named it. Undefined where the source draws no collection,
 * so the write is judged as it came.
 */
async function templateCopyData(
  data: Readonly<Record<string, unknown>>,
  source: Readonly<Record<string, unknown>>,
  templatesOf: CollectionTemplatesRead
): Promise<Record<string, unknown> | undefined> {
  const collection =
    templateCollectionOf(source) ??
    namedCollection(source[TEMPLATE_ENTRY_COLLECTION_FIELD]);
  if (collection === null) return undefined;
  const base = sourceTitle(source);
  // The duplicate's own title for a copy is the first copy of the name; any
  // other is the caller's, kept as given and judged as any name is.
  const title =
    data.title === copyValue(base)
      ? await firstFreeCopyValue(
          base,
          await namesTakenIn(collection, templatesOf)
        )
      : data.title;
  return {
    ...data,
    title,
    [TEMPLATE_COLLECTION_FIELD]: null,
    [TEMPLATE_ALTERNATE_OF_FIELD]: collection,
    [TEMPLATE_ADDRESS_FIELD]: null,
    [TEMPLATE_ENTRY_FIELD]: null,
    [TEMPLATE_ENTRY_COLLECTION_FIELD]: null,
    [TEMPLATE_ENTRY_ID_FIELD]: null,
    [TEMPLATE_FORKED_FROM_FIELD]: null,
  };
}

/**
 * Whether a name is taken among `collection`'s templates, compared as the
 * guard compares two names (trimmed, composed, without case), from one read.
 */
async function namesTakenIn(
  collection: string,
  templatesOf: CollectionTemplatesRead
): Promise<(candidate: string) => Promise<boolean>> {
  const taken = new Set(
    (await templatesOf(collection)).map(template => nameKeyOf(template.title))
  );
  return candidate => Promise.resolve(taken.has(nameKeyOf(candidate)));
}

/**
 * Register the copy on the templates collection, as a `beforeCreate` hook,
 * so the copy's fields are validated and then judged by the guard as any new
 * alternate is: its collection may have one and has its default, and its
 * name is free.
 */
export function registerTemplateCopies(
  hooks: TemplateCopyHooks,
  setup: TemplateCopySetup
): void {
  hooks.on("beforeCreate", setup.templatesCollection, async context => {
    const hook = recordOf(context);
    const id = copiedTemplateId(hook, setup.templatesCollection);
    const data = recordOf(hook?.data);
    if (id === null || data === null) return undefined;
    const source = await setup.storedTemplate(id);
    return source === null
      ? undefined
      : templateCopyData(data, source, setup.templatesOf);
  });
}

/**
 * The id of the template a create copies, as the core told its hooks
 * (`copiedFrom`), or null for any other create. Null too inside a caller's
 * transaction, where reading the source would wait on the connection that
 * transaction holds: the write is then judged as it came.
 */
function copiedTemplateId(
  hook: Readonly<Record<string, unknown>> | null,
  templatesCollection: string
): string | null {
  if (hook === null || hook.executor !== undefined) return null;
  const copied = recordOf(hook.copiedFrom);
  return copied?.collection === templatesCollection &&
    typeof copied.id === "string"
    ? copied.id
    : null;
}
