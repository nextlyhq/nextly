/**
 * A plugin's question "may this person write this document as I am about
 * to", answered without writing it.
 *
 * A plugin that rewrites content site-wide on a person's behalf (converting a
 * component's copies into plain blocks before the component goes, say) must
 * know before it changes anything that every write it will make would be
 * allowed, or it changes some documents and is refused on the next, leaving
 * the site half-done. `ctx.caller.can(..., { anyEntry: true })` answers yes
 * for a rule that lets the person change only some entries, and says nothing
 * of the publish gate or of field rules, so it cannot be that check.
 *
 * {@link mayWriteEntry} asks the gates the update itself asks, for this one
 * document, in the language it would be written in:
 *
 * - the update gate: the person's grant, and a rule's row filter matched
 *   against this entry (`canUpdateEntry`, the update's own check; for a
 *   Single, its update gate on the stored row);
 * - where the status the write names moves the document into or out of
 *   published, the publish or unpublish gate the same way, and only then:
 *   core's update asks it on that condition alone, as
 *   `resolvePublishTransition` classifies the stored status against the named
 *   one (`canMoveEntryStatus`; for a Single, its own lifecycle gate). A write
 *   keeping the document's status asks nothing more, as the update does;
 * - for each field named, the field's own update rule, which an update
 *   applies by leaving out a field the person may not set: a field it would
 *   leave out answers no, and so does a group or a list in which the body
 *   sends one, at any depth, otherwise than the person is shown it. Such a
 *   field sent as they are shown it, or left out of its group, changes
 *   nothing and answers yes; a hidden field and a password are shown to
 *   nobody, so a body leaves them out. A field group's own fields are not
 *   judged here (`fieldPartsHaveEditRules` says whether they have rules). The
 *   rules are run over the body the write would send, as the update runs them
 *   over its own: the values `data` gives, the status the check names, and
 *   `null` for a field named only in `fields`,
 *   laid over the document as it is stored in the write's language, as the
 *   update lays its body over it. A rule reading `data` therefore judges what
 *   it will judge on the write when the check gives the write's values, a
 *   field the body leaves out read at its stored value.
 *
 * No hook runs, nothing is written, and a document that does not exist, nor
 * one in a collection or a Single the site hasn't got, answers `false`, as one
 * the person may not write. A `beforeChange` hook
 * that changes the body runs only on the write, so a rule is judged on the
 * body as the plugin sends it.
 *
 * @module plugins/entry-write-access
 * @experimental
 */
import { z } from "zod";

import {
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../auth/access/rule-language";
import { getService } from "../di";
import {
  readDocumentIn,
  storedForWriteRules,
  type TranslatedDocument,
} from "../domains/i18n/pipeline/document-access";
import {
  singleDocumentEditable,
  singleDocumentStatusMoveAllowed,
} from "../domains/singles/services/single-document-access";
import { NextlyError } from "../errors";
import {
  hiddenFieldPaths,
  withoutHidden,
} from "../runtime/routing/declared-fields";
import type { CollectionsHandler } from "../services/collections-handler";
import { registeredContentSnapshot } from "../services/lib/registered-content-slugs";
import {
  callerAccessGrants,
  fieldWritesRefused,
  type FieldPlace,
} from "../shared/lib/field-level-registry";

import type { PluginRouteIdentity } from "./routes/route-types";

/** @experimental The document a write check names, and the write it asks about. */
export type PluginWriteCheck = (
  | {
      readonly collection: string;
      readonly id: string;
      readonly single?: never;
    }
  | {
      readonly single: string;
      readonly collection?: never;
      readonly id?: never;
    }
) & {
  /**
   * The status the write names, if it names one: its lifecycle gate is asked
   * only where it moves the document into or out of published.
   */
  readonly status?: string;
  /** The top-level fields the write sets, each judged by its update rule. */
  readonly fields?: readonly string[];
  /**
   * The body the write sends, by top-level field: each field it names is
   * judged as `fields` are, and every rule is run over this body, with
   * `status` the one the check names.
   */
  readonly data?: Readonly<Record<string, unknown>>;
  /** The language the write is made in. */
  readonly locale?: string;
};

/** A person, as `ctx.caller.identity()` resolved them, and nothing else. */
const PERSON = z.looseObject({
  user: z.looseObject({ id: z.string().min(1) }),
  overrideAccess: z.undefined().optional(),
});

const NAME = z.string().min(1).max(255);
const PARTS = {
  status: NAME.optional(),
  fields: z.array(NAME).max(64).optional(),
  data: z
    .record(NAME, z.unknown())
    .refine(body => Object.keys(body).length <= 64)
    .optional(),
  locale: NAME.optional(),
};

/** One document, an entry or a Single, never both. */
const CHECK = z.union([
  z.strictObject({ collection: NAME, id: NAME, ...PARTS }),
  z.strictObject({ single: NAME, ...PARTS }),
]);

/**
 * @experimental Whether `identity` may make this write of this document,
 * judged by the gates the write asks, as the module docblock lists them, with
 * no hook run and nothing written. `false` for a document that does not
 * exist, one in a collection or a Single the site hasn't got among them.
 * Refused for anything but a route's caller as
 * `ctx.caller.identity()` resolved them.
 */
export async function mayWriteEntry(
  identity: PluginRouteIdentity,
  check: PluginWriteCheck
): Promise<boolean> {
  if (!PERSON.safeParse(identity).success) {
    throw NextlyError.invalidInput({ message: IDENTITY_REFUSAL });
  }
  const named = CHECK.safeParse(check);
  if (!named.success) {
    throw NextlyError.invalidInput({ message: CHECK_REFUSAL });
  }
  const asked = named.data;
  const locale = asked.locale;
  return withRuleLanguage(registeredWriteLanguagesFor(locale), async () => {
    const gates =
      "single" in asked && asked.single !== undefined
        ? await singleGates(identity, asked.single, asked.status, locale)
        : await entryGates(
            identity,
            asked as { collection: string; id: string },
            asked.status,
            locale
          );
    if (!gates) return false;
    return fieldsKept(identity, asked, {
      fields: asked.fields ?? [],
      ...(asked.data === undefined ? {} : { data: asked.data }),
      ...(asked.status === undefined ? {} : { status: asked.status }),
    });
  });
}

/** Whether `identity` may change one field of an entry to `value`, as {@link fieldsMayChange} judges it. */
export async function mayChangeField(
  identity: PluginRouteIdentity,
  change: {
    readonly collection: string;
    readonly id: string;
    readonly field: string;
    readonly value: unknown;
  }
): Promise<boolean> {
  const { collection, id, field, value } = change;
  const may = await fieldsMayChange(
    identity,
    { collection, id },
    new Map([[field, value]])
  );
  return may.has(field);
}

/**
 * Of the fields `changes` names, each with the value it would be given, those `identity` may change:
 * the update gate, and each field's own update rule, asked as a change of that field alone. A part
 * inside one they may not set doesn't leave it out, though {@link mayWriteEntry} answers no to it: a
 * save keeps such a part back and saves the rest. What the rules are judged by is read once, however
 * many fields are asked about.
 */
export async function fieldsMayChange(
  identity: PluginRouteIdentity,
  entry: { readonly collection: string; readonly id: string },
  changes: ReadonlyMap<string, unknown>
): Promise<ReadonlySet<string>> {
  const may = new Set<string>();
  await withRuleLanguage(registeredWriteLanguagesFor(undefined), async () => {
    if (!(await entryGates(identity, entry, undefined, undefined))) return;
    const refusedOf = await writesJudged(identity, entry);
    for (const [field, value] of changes) {
      const refused = await refusedOf({
        fields: [field],
        data: { [field]: value },
      });
      // The field itself, not a part of it: the save keeps a part back.
      if (!refused.some(place => place.length === 1 && place[0] === field)) {
        may.add(field);
      }
    }
  });
  return may;
}

/**
 * Whether the site has no such collection, or no such Single, by its own list of its content: one made
 * in the visual builder since the start is in it. A list that couldn't be read whole says nothing of a
 * name it lacks, so the gates are asked then.
 */
async function siteLacks(
  kind: "collection" | "single",
  slug: string
): Promise<boolean> {
  const { kinds, degraded } = await registeredContentSnapshot();
  return !degraded && kinds.get(slug) !== kind;
}

/** An entry's update gate, and its lifecycle gate where the status moves. */
async function entryGates(
  identity: PluginRouteIdentity,
  entry: { readonly collection: string; readonly id: string },
  status: string | undefined,
  locale: string | undefined
): Promise<boolean> {
  if (await siteLacks("collection", entry.collection)) return false;
  const handler: CollectionsHandler = getService("collectionsHandler");
  const asked = {
    collectionName: entry.collection,
    entryId: entry.id,
    user: identity.user,
    ...(identity.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: identity.authenticatedScope }),
    ...(locale === undefined ? {} : { locale }),
  };
  if (!(await handler.canUpdateEntry(asked))) return false;
  return (
    status === undefined ||
    handler.canMoveEntryStatus({ ...asked, nextStatus: status })
  );
}

/** A Single's update gate, and its lifecycle gate where the status moves. */
async function singleGates(
  identity: PluginRouteIdentity,
  slug: string,
  status: string | undefined,
  locale: string | undefined
): Promise<boolean> {
  if (await siteLacks("single", slug)) return false;
  const subject = {
    user: identity.user,
    routeAuthorized: false,
    ...(identity.authenticatedScope === undefined
      ? {}
      : { actor: identity.authenticatedScope }),
    ...(locale === undefined ? {} : { locale }),
  };
  if (!(await singleDocumentEditable(slug, subject))) return false;
  return (
    status === undefined ||
    singleDocumentStatusMoveAllowed(slug, status, subject)
  );
}

/** The document a write check names: a Single by its slug, or an entry by its collection and id. */
function checkedDocument(asked: {
  readonly single?: string;
  readonly collection?: string;
  readonly id?: string;
}): TranslatedDocument {
  return asked.single !== undefined
    ? { kind: "single", slug: asked.single }
    : { kind: "collection", slug: asked.collection ?? "", id: asked.id ?? "" };
}

/**
 * The document as this person is shown it: as their own read gives it, no read
 * hook run, its pending change in place where they are shown one, and without
 * its hidden fields and passwords, which no form shows.
 */
async function shownTo(
  identity: PluginRouteIdentity,
  document: TranslatedDocument,
  locale: string | undefined
): Promise<Record<string, unknown> | null> {
  const read = await readDocumentIn(
    document,
    {
      user: identity.user,
      authenticatedScope: identity.authenticatedScope,
    },
    locale,
    { hooksWaived: true, draft: true }
  );
  if (read === null) return null;
  const { kind, slug } = document;
  return withoutHidden(read, await hiddenFieldPaths({ kind, slug }));
}

/** The document a check names, and its language. */
interface AskedDocument {
  readonly single?: string;
  readonly collection?: string;
  readonly id?: string;
  readonly locale?: string;
}

/** What a check says of the write: the fields it names, its body and its status. */
interface AskedWrite {
  readonly fields: readonly string[];
  readonly data?: Readonly<Record<string, unknown>>;
  readonly status?: string;
}

/** The fields a write sends: those it names, and those of its body. */
const fieldsSent = ({ fields, data = {} }: AskedWrite): string[] => [
  ...new Set([...fields, ...Object.keys(data)]),
];

/** Whether the field update rules an update applies refuse nothing of what is named, at any depth. */
async function fieldsKept(
  identity: PluginRouteIdentity,
  asked: AskedDocument,
  write: AskedWrite
): Promise<boolean> {
  const named = new Set(fieldsSent(write));
  if (named.size === 0) return true;
  const refused = await (await writesJudged(identity, asked))(write);
  return !refused.some(([at]) => named.has(String(at)));
}

/**
 * What the field update rules an update applies refuse of each write asked about, each by its place:
 * the same pass the write runs, as the person, over the body the write would send (see the module
 * docblock). The body is copied first, since the pass removes what it refuses from the object it is
 * handed. The document, as stored and as the person is shown it, and their grants are read once for
 * every write asked about.
 */
async function writesJudged(
  identity: PluginRouteIdentity,
  asked: AskedDocument
): Promise<(write: AskedWrite) => Promise<readonly FieldPlace[]>> {
  const document = checkedDocument(asked);
  // The document as stored in the write's language, which the update reads
  // its body over, so the rules here read the same document it will.
  const entry = await storedForWriteRules(document, asked.locale);
  const grants = callerAccessGrants(identity.user, identity.authenticatedScope);
  let shown: ReturnType<typeof shownTo> | undefined;
  return write => {
    const data: Record<string, unknown> = {
      ...Object.fromEntries(fieldsSent(write).map(field => [field, null])),
      ...structuredClone(write.data ?? {}),
      ...(write.status === undefined ? {} : { status: write.status }),
    };
    return fieldWritesRefused(
      {
        kind: document.kind,
        slug: document.slug,
        data,
        operation: "update",
        user: identity.user,
        ...(identity.authenticatedScope === undefined
          ? {}
          : { authenticatedScope: identity.authenticatedScope }),
        grants,
        ...(asked.id === undefined ? {} : { id: asked.id }),
        ...(entry === null ? {} : { entry }),
      },
      () => (shown ??= shownTo(identity, document, asked.locale))
    );
  };
}

const IDENTITY_REFUSAL =
  "A write check is made as a route's caller, as `ctx.caller.identity()` resolved them.";

const CHECK_REFUSAL =
  "A write check names one document (a collection and an entry id, or a Single, and not both), and may name the status the write names, the fields it sets, the body it sends, and its language.";
