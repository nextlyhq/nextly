import {
  addressableFields,
  extractFieldGroupReferences,
  isFieldGroupFieldType,
  NextlyError,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import type { AIProviderRunRequest } from "nextly/ai-contract";

import { madeByWords } from "../suggestions/activity";

import { DRAFT_AUDIT_KINDS } from "./audit";
import { runHasNoReader } from "./errors";
import {
  holdsSubmissions,
  USERS_COLLECTION,
  type NeverSendField,
} from "./never-send";
import { createNeverSendStore } from "./never-send-store";
import type { AnsweredBy, PipelineRun } from "./types";

/**
 * What the site's registry says of a collection or Single a run or the
 * never-send list names.
 */
export interface CollectionFacts {
  /**
   * What the slug names: a collection, a Single, or nothing the site has. A
   * registry that can't tell (its read failed) answers as if nothing,
   * refusing the run rather than sending without its protections.
   */
  readonly kind: "collection" | "single" | "none";
  /** Its top-level field names, lowered; null where the site doesn't list them. */
  readonly fieldNames: ReadonlySet<string> | null;
  /**
   * The same names spelled as declared, which a field is asked for by;
   * absent where the site doesn't list them.
   */
  readonly declaredNames?: readonly string[];
  /**
   * The dotted paths of its fields held back by their type (password and
   * email fields), at any depth, and of components whose fields can't be
   * read here, held back whole.
   */
  readonly heldBackPaths: ReadonlySet<string>;
  /** Whether it holds what visitors sent through forms: nothing of it is sent. */
  readonly holdsSubmissions: boolean;
}

/**
 * What a run reads from the site it runs in: the entry its target names, the
 * owner's never-send list, and what the site records of a collection.
 */
export interface PipelineSite {
  /**
   * What a run is about, read through the reader core hands the run, judged
   * as the run's caller (the person, their key's scope, their claims): one
   * entry by its id, or the Single `collection` names when there is no id,
   * either with its related entries as their ids (depth 0). Null when there
   * is no such entry. The one place a run reads content; a run with no reader (trusted
   * server code, which names no caller) reads nothing.
   */
  readTarget(
    request: AIProviderRunRequest,
    collection: string,
    id: string | undefined
  ): Promise<Record<string, unknown> | null>;
  neverSend(): Promise<readonly NeverSendField[]>;
  collectionFacts(collection: string): Promise<CollectionFacts>;
  /** Writes the activity line of a run's draft: what made it, the task and the entry, never the text. */
  draftSaved(run: PipelineRun, answeredBy: AnsweredBy): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The field types whose every value is held back, whatever the field's name. */
const HELD_BACK_TYPES: ReadonlySet<string> = new Set(["password", "email"]);

/**
 * The dotted paths, under `above`, of the fields in `fields` held back by
 * their type, at any depth: inside groups and repeaters, and inside the
 * components a component field names, read from the components the site
 * declares in code. A component field whose components can't all be read
 * here (one made in the admin) is held back whole, since what is in it
 * can't be judged.
 */
function heldBackPathsOf(
  fields: unknown,
  components: (slug: string) => unknown,
  above: readonly string[] = []
): string[] {
  // The fields at this level as core addresses them: an unnamed layout
  // container's fields sit beside its siblings in the stored entry, so they
  // are judged here at that level, not skipped with the container.
  return addressableFields(fields).flatMap((field: unknown) => {
    if (!isRecord(field) || typeof field["name"] !== "string") return [];
    const at = [...above, field["name"]];
    const type = field["type"];
    if (typeof type === "string" && HELD_BACK_TYPES.has(type)) {
      return [at.join(".")];
    }
    // Which field types hold components, and which keys name them, are
    // core's answers (the current, migrated and retired spellings alike), so
    // a definition stored under any of them is judged by its own fields
    // rather than held back whole for want of a key read here.
    if (isFieldGroupFieldType(type)) {
      const { single, many } = extractFieldGroupReferences(field);
      const slugs = single !== undefined ? [single] : (many ?? []);
      const declared = slugs.map(components);
      if (slugs.length === 0 || declared.some(each => !isRecord(each))) {
        return [at.join(".")];
      }
      return declared.flatMap(each =>
        heldBackPathsOf(isRecord(each) ? each["fields"] : [], components, at)
      );
    }
    return heldBackPathsOf(field["fields"], components, at);
  });
}

/** Each field's name, of a registry's field list. */
function namesOf(fields: unknown): string[] {
  // As core addresses them, an unnamed layout container's fields included.
  return addressableFields(fields).flatMap((field: unknown) =>
    isRecord(field) && typeof field["name"] === "string" ? [field["name"]] : []
  );
}

/** The site a run reads from, over the plugin's context at its start. */
export function siteOf(ctx: PluginContext): PipelineSite {
  const store = createNeverSendStore(ctx.db);
  return {
    readTarget: async (request, collection, id) => {
      const content = request.content;
      if (content === undefined) throw runHasNoReader(request);
      if (id === undefined) {
        // Depth 0, as for an entry: a relationship goes as an id.
        const single: unknown = await content.findSingle(collection, {
          depth: 0,
        });
        return isRecord(single) ? single : null;
      }
      // Depth 0, which the reader's list takes: a relationship goes as the
      // related entry's id, never as the entry itself, whose fields (a
      // user's email among them) the task never declared.
      const found = await content.listEntries(collection, {
        where: { id: { equals: id } },
        depth: 0,
        pagination: { limit: 1 },
      });
      const entry: unknown = found.data[0];
      return isRecord(entry) ? entry : null;
    },
    neverSend: () => store.read(),
    draftSaved: async ({ task, request }, { model }) => {
      const { collection = "", field = "" } = request.target ?? {};
      await ctx.audit?.write({
        kind: DRAFT_AUDIT_KINDS.saved,
        actorUserId: request.personId,
        metadata: {
          madeBy: madeByWords({
            taskName: task.name,
            model,
            agentId: request.agent?.id ?? null,
            agentName: request.agent?.name ?? null,
          }),
          task: `${task.owner}/${task.name}`,
          collection,
          entryId: request.draft?.entry.id ?? "",
          field,
        },
      });
    },
    collectionFacts: async slug => {
      // The components the site declares in code, by slug: what a component
      // field's fields are judged by.
      const declared: readonly unknown[] = ctx.config.fieldGroups ?? [];
      const components = (component: string) =>
        declared.find(each => isRecord(each) && each["slug"] === component);
      if (slug === USERS_COLLECTION) {
        return {
          kind: "collection",
          fieldNames: null,
          heldBackPaths: new Set(["password", "email"]),
          holdsSubmissions: false,
        };
      }
      // Read as the system: what the site records, not its content. Core
      // answers a registry read that fails as it answers a slug it doesn't
      // have, so either is "none" here, and a run naming it is refused.
      const record: unknown = await ctx.services.collections
        .getCollection(slug, {})
        .catch((error: unknown) => {
          if (NextlyError.is(error) && error.code === "NOT_FOUND") return null;
          throw error;
        });
      if (isRecord(record)) {
        const fields: unknown = record["fields"];
        const names = namesOf(fields);
        const source = record["source"];
        return {
          kind: "collection",
          fieldNames: new Set(names.map(name => name.toLowerCase())),
          declaredNames: names,
          heldBackPaths: new Set(heldBackPathsOf(fields, components)),
          holdsSubmissions: holdsSubmissions(
            slug,
            typeof source === "string" ? source : null,
            names
          ),
        };
      }
      const listed = await ctx.services.singles.list({ slugAllowlist: [slug] });
      const single = listed.data.find(each => each.slug === slug);
      if (single === undefined) {
        return {
          kind: "none",
          fieldNames: new Set(),
          heldBackPaths: new Set(),
          holdsSubmissions: holdsSubmissions(slug, null, []),
        };
      }
      const names = namesOf(single.fields);
      return {
        kind: "single",
        fieldNames: new Set(names.map(name => name.toLowerCase())),
        declaredNames: names,
        heldBackPaths: new Set(heldBackPathsOf(single.fields, components)),
        holdsSubmissions: false,
      };
    },
  };
}
