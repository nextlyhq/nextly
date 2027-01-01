/**
 * The Singles a plugin is allowed to see.
 *
 * The counterpart to `ctx.services.collections` for the other kind of content:
 * what Singles are declared, and what fields they have.
 *
 * Both are needed because Singles are reached through a different service with
 * a different shape, so a capability that cuts across content has to handle
 * them SEPARATELY. One written against collections alone covers half the app
 * and reports success — a document sweep finds no reference in a Single, and
 * cannot tell that from there being none.
 *
 * ## Deliberately read-only, and deliberately narrow
 *
 * This exposes the REGISTRY — what Singles are declared and what fields they
 * have — and one read of a Single's content, `get`, which goes through the
 * ordinary content path: the Single's access decision, its read hooks and its
 * field rules, as the caller the plugin names, exactly as a collection read
 * through `ctx.services.collections` is judged. Nothing here writes.
 *
 * Narrow because the surface is public API: a method added here cannot be
 * withdrawn without breaking an installed plugin, while one omitted can be
 * added the day somebody needs it.
 *
 * ## Why "does not create anything" is stated rather than assumed
 *
 * A read-shaped call on the Single path is NOT automatically free of side
 * effects. The readable half of `assertSinglePreviewable` CREATES the Single's
 * row when it is absent, which is correct there and would be a disaster here: a
 * plugin walking every Single to build an index would bring every Single in the
 * app into existence as a side effect of looking, silently, and the walk would
 * look like it was working.
 *
 * The listing below reads `dynamic_singles`, the REGISTRY table, through
 * `listRecords` — a query, with no insert on any path. It is structurally
 * incapable of materialising a content row because it never touches one. That
 * is the property to preserve if this is ever re-pointed at another service.
 *
 * @module plugins/plugin-singles
 */
import { runWithAccessMemo } from "../auth/access/request-memo";
import { typeHasNestedFields } from "../collections/fields/guards";
import { createErrorFromSingleResult } from "../direct-api/namespaces/helpers";
import { isFieldLocalized } from "../domains/i18n/classify-fields";
import { withCurrentLanguages } from "../domains/i18n/configured-locales";
import type { SingleEntryService } from "../domains/singles/services/single-entry-service";
import type {
  ListSinglesOptions,
  SingleRegistryService,
} from "../domains/singles/services/single-registry-service";
import type { SingleDocument } from "../domains/singles/types";
import { NextlyError } from "../errors/nextly-error";
import type { StatusOption } from "../lib/status-filter";
import type {
  DynamicSingleRecord,
  SingleSource,
} from "../schemas/dynamic-singles/types";

import { runAsCalled, type ServiceOpts } from "./service-opts";

/**
 * @public Read-only registry access to the app's Singles.
 *
 * Addressed by SLUG. A Single's row may not exist until something writes to it,
 * so its row id is not a name you can hold — the slug is the stable one, and it
 * is what preview tokens are scoped on for the same reason. A consumer keying
 * anything on a Single's id will work until it meets a Single nobody has edited.
 */
/**
 * A field as this listing can return it: JSON, with every function gone.
 *
 * NOT `FieldConfig`. The registry reads `dynamic_singles.fields`, a JSON
 * column, so a code-first field declaring a function-valued option — a
 * `defaultValue` computed at write time, a custom `validate` — arrives here
 * with that option simply absent. `single-mutation-service.ts` says the same
 * thing from the other side: "serialized field defs drop them".
 *
 * Typing this as `FieldConfig` would promise a plugin it may call
 * `field.defaultValue()`, which is a type contract the data cannot honour —
 * and the failure would be a `TypeError` in somebody's plugin rather than a
 * compile error here.
 *
 * Declared: `name` and `type`, `fields` for the container types, and the
 * details a collection's record also gives a field (its label, whether it is
 * required, whether it is translated, and what it relates to). Each survives
 * serialization as plain JSON, and each is published only where the stored
 * value has the type declared here.
 *
 * Deliberately no index signature. Adding one to keep the remaining options
 * reachable as `unknown` reads as generous and costs more than it gives: a
 * closed interface is not assignable to a type carrying an index signature, so
 * the projection would need a double assertion to compile — and a double
 * assertion is what lets an overstated type through unnoticed. A consumer
 * needing an option beyond these three narrows the value itself, where it knows
 * which field type it holds and what that option should be.
 */
export interface SerializedFieldConfig {
  /**
   * Optional, because a nested field's name is.
   *
   * Presentational field types carry no name, so a consumer keying anything on
   * it — a lookup, a path, a dedup — has to handle its absence.
   */
  name?: string;
  type: string;
  /**
   * Nested fields, present only for the CONTAINER types.
   *
   * A contributed field type carries an index signature, so it may hold a
   * `fields` option of any shape as its own private configuration — a record, a
   * string, anything its plugin reads. Passing that through under this name
   * would promise an array a caller can `.map()` and hand it something else.
   *
   * The projection therefore keeps `fields` only where the type is one the
   * engine treats as a container AND the value really is an array, which is the
   * same rule `fields-payload.ts` applies before walking nested fields.
   */
  fields?: SerializedFieldConfig[];
  /** The label the admin shows, where the field declares one. */
  label?: string;
  /** Whether a value is required, where the field says. */
  required?: boolean;
  /**
   * Whether the field's values are kept per language: false on a Single that
   * is not translated, and otherwise the field's own `localized` flag, or the
   * default its type has (text-like types translate, the rest are shared).
   * Answered by the one rule storage uses (`isFieldLocalized`), so a plugin
   * reading it reads what is stored, not what a flag happens to say.
   *
   * @experimental
   */
  localized: boolean;
  /** What a relationship or upload field points at: one slug, or several. */
  relationTo?: string | string[];
}

/**
 * A Single as this listing can describe it.
 *
 * Declared member by member rather than derived from `DynamicSingleRecord`
 * with the awkward parts subtracted. That distinction is the whole point: an
 * `Omit<..., "fields">` inherits every OTHER member exactly as the registry
 * declares it, including the ones the registry cannot actually return —
 *
 * - `admin.preview.url` is `(document) => string | null`. The registry reads
 *   `admin` back through `JSON.parse`, and JSON has no functions, so a plugin
 *   calling it gets a `TypeError` from a type that promised a callable.
 * - `createdAt` and `updatedAt` are declared `Date` and produced by
 *   `normalizeDbTimestamp`, whose signature is `(value: unknown) => string |
 *   null`. The registry bridges that with `as unknown as Date`, so
 *   `record.createdAt.getTime()` compiles and throws.
 *
 * Subtracting those two as well would fix today's members and leave the same
 * trap armed for tomorrow's: anything added to the registry record arrives
 * here unexamined, with its declared type republished as plugin API. Listing
 * what this surface can honour means a new registry member is absent until
 * somebody decides it belongs, which is the safe direction for a published
 * type.
 *
 * Narrow on purpose. A member omitted can be added when somebody needs it; a
 * member published cannot be withdrawn without breaking an installed plugin.
 */
export interface PluginSingleRecord {
  id: string;
  /** The stable name. A Single's row may not exist; its slug always does. */
  slug: string;
  label: string;
  /**
   * Absent rather than null.
   *
   * `dynamic_singles.description` is nullable in all three dialects and the
   * registry's deserializer preserves that through an unchecked cast to
   * `string | undefined`, so the value really can be `null`. Publishing it as
   * optional and normalizing at the seam means `record.description?.trim()`
   * works, where a caller checking `!== undefined` on a null would have thrown.
   */
  description?: string;
  /** The declaration, whether or not anybody has written to this Single. */
  fields: SerializedFieldConfig[];
  /** Where it came from: declared in code, built in the UI, or built in. */
  source: SingleSource;
  /**
   * Whether the Single is translated: its content is kept per language.
   *
   * @experimental
   */
  localized: boolean;
  /**
   * Whether the Single keeps drafts: a draft and a published state, of which a
   * visitor reads only the published one.
   *
   * @experimental
   */
  status: boolean;
  /**
   * The schema marker: a hash of the Single's fields, which changes exactly
   * when they do. The same hash, by the same function, a collection's record
   * carries, so a plugin keeping an index of both can tell either kind's
   * schema moved by comparing this one value.
   *
   * @experimental
   */
  schemaHash: string;
}

/*
 * `createdAt` and `updatedAt` are deliberately ABSENT.
 *
 * The registry hands them over as ISO strings cast to `Date` (above), so a
 * caller calling a date method on one throws. Publishing them would make that
 * cast plugin API, and nothing this surface exists for reads them. A member
 * omitted can be added once the registry answers a real `Date`; one published
 * cannot be withdrawn.
 */

/**
 * What a plugin's read of a Single's content may ask for, beside who it reads
 * as (the `ServiceOpts` after it). The same choices, under the same names, a
 * Direct API `findSingle` takes, so one idea has one spelling.
 *
 * @experimental
 */
export interface PluginSingleReadOptions {
  /**
   * Answer the pending working draft in place of the live document, where one
   * exists. Granted only to a reader the Single's own rule lets edit or
   * publish it, or the system: anyone else, a visitor among them, reads the
   * published values.
   *
   * Alone it does not reach a Single that has never been published, which is
   * not found until `status: "all"` is named beside it.
   *
   * @default false
   */
  draft?: boolean;
  /**
   * Which lifecycle states the read may answer, on a Single that keeps
   * drafts. Absent, the read takes a collection read's default: published
   * for a visitor and for a person, every state for the system.
   *
   * This is no permission check. `"all"` and `"draft"` answer a Single that
   * was never published to anyone who may read it: a person who holds the
   * read permission alone, and a `principal`, somebody a plugin signed in to
   * the site. Only a visitor, a call naming nobody, is bounded to published
   * content whatever this names. So do not pass on a value a request gave.
   *
   * The draft waiting behind a published Single is not among these states:
   * only `draft` asks for it, and that is checked.
   */
  status?: StatusOption;
  /** How deep relationships are expanded, as on a collection read. */
  depth?: number;
}

/** What a plugin gets back from listing Singles. */
export interface PluginSinglesResult {
  data: PluginSingleRecord[];
  total: number;
}

export interface PluginSinglesService {
  /**
   * List the declared Singles, with their field definitions.
   *
   * Returns what {@link PluginSingleRecord} declares — identity, label,
   * description, field definitions and origin. It does NOT return any Single's
   * content, and it creates nothing; see the module note.
   *
   * ## A row can outlive its declaration
   *
   * Removing a code-first Single from config leaves its registry row readable
   * until someone runs the destructive cleanup — `reload-config.ts` says so
   * where it prunes the defaults, describing "a removed single's registry row
   * (which stays readable)". Such a row is returned here, carrying
   * the source it was recorded with: `"code"`, or `plugin:<name>` for one a
   * plugin contributed.
   *
   * It is NOT filtered out at this layer, and that is deliberate rather than an
   * omission. Filtering after `listSingles` returns would happen after the
   * registry has already applied `limit` and `offset`, so a page holding an
   * orphan would come back short while live Singles waited on later pages, and
   * a total computed from what survived would describe one page rather than the
   * result. Filtering correctly means excluding the row before pagination,
   * which only the registry can do — it holds both the rows and the live
   * code-first snapshot that says which slugs are still declared.
   *
   * A caller that must exclude them can: `source` is on every record, and a
   * plugin holds `ctx.config.singles`. Doing it here would also make this
   * surface answer differently from every other reader of the same registry.
   *
   * A returned entry says a Single is DECLARED, never that it has been written
   * to. `fields` is the declaration, so a consumer looking for a particular
   * field type finds it here whether or not anybody has filled it in.
   */
  list(options?: ListSinglesOptions): Promise<PluginSinglesResult>;

  /**
   * Read a Single's content, as the caller `opts` names: the system, a person
   * (`as: "user"` with `user`, or a `principal`), or, naming nobody, a
   * signed-out visitor.
   *
   * Judged as a collection read through `ctx.services.collections` is: the
   * one access decision, then the Single's read hooks and its fields' read
   * rules. The system skips the access decision and the field rules, as it
   * does there; the hooks run for every caller. `opts.locale` and
   * `opts.fallbackLocale` choose the language of a translated Single; `read`
   * chooses drafts.
   *
   * A Single nobody has written to answers its default document, built and
   * not stored: this read creates nothing. Its `id` is made anew by each
   * read, so name such a Single by its slug. Where the Single keeps drafts,
   * those defaults are a draft: a visitor and a person are told it is not
   * found, and only the system, or a person or `principal` whose `status`
   * asks for unpublished content, is given them.
   *
   * A field the admin hides (`admin.hidden`) is in the answer: that flag is
   * about the admin's forms, not about secrecy. Passwords never are.
   *
   * @experimental
   */
  get(
    slug: string,
    read?: PluginSingleReadOptions,
    opts?: ServiceOpts
  ): Promise<SingleDocument>;
}

/**
 * Wrap the registry service in the narrow read-only surface plugins get.
 *
 * A wrapper rather than handing over the service itself, because the registry
 * can register, lock, and rewrite migration status. Passing it directly would
 * publish all of that as plugin API by accident, and the omission would be
 * invisible — nothing about `services.singles = singleRegistry` looks like it
 * grants a plugin the ability to unregister a Single.
 */
/**
 * Project a registry record onto what this surface publishes.
 *
 * A real projection rather than an assertion, because the two shapes genuinely
 * differ: the registry declares `createdAt` as `Date` and holds a string. A
 * cast would have compiled and republished the same untruth one layer out,
 * which is what makes copying members across deliberate work rather than
 * plumbing.
 *
 */
/**
 * One field, reduced to what this surface can promise about it.
 *
 * Recursive, because a container's children are fields too and inherit the same
 * uncertainty about their own `fields` option.
 */
/**
 * A field as the registry stores it, every member this surface may publish
 * typed `unknown` until the projection below has checked it: the registry's
 * JSON is the field's declaration, which carries whatever its type or its
 * plugin put there.
 */
interface StoredField {
  name?: string;
  type: string;
  fields?: unknown;
  label?: unknown;
  required?: unknown;
  localized?: unknown;
  relationTo?: unknown;
  virtual?: unknown;
  options?: unknown;
}

/**
 * Whether a stored field's values are kept per language on a Single that is
 * (or is not) translated, by the one rule storage uses. Only the members that
 * rule reads are handed to it, each where it has the type the rule expects.
 */
function fieldLocalized(field: StoredField, singleLocalized: boolean): boolean {
  return isFieldLocalized(
    {
      type: field.type,
      name: field.name ?? "",
      ...(typeof field.localized === "boolean"
        ? { localized: field.localized }
        : {}),
      ...(typeof field.virtual === "boolean" ? { virtual: field.virtual } : {}),
      options: field.options,
    },
    singleLocalized
  );
}

/** A stored relation target, where it is one slug or a list of them. */
function relationTargetOf(value: unknown): string | string[] | undefined {
  if (typeof value === "string") return value;
  return Array.isArray(value) && value.every(slug => typeof slug === "string")
    ? value
    : undefined;
}

/**
 * The optional details of a stored field this surface publishes, each only
 * where it holds the type declared for it: a contributed field type may store
 * anything under these names. An absent detail stays absent: writing
 * `undefined` would put the key in `Object.keys` and in an `in` check while
 * the type says the member is optional.
 */
function optionalDetailsOf(
  field: StoredField
): Pick<SerializedFieldConfig, "name" | "label" | "required" | "relationTo"> {
  const target = relationTargetOf(field.relationTo);
  return {
    ...(field.name === undefined ? {} : { name: field.name }),
    ...(typeof field.label === "string" ? { label: field.label } : {}),
    ...(typeof field.required === "boolean"
      ? { required: field.required }
      : {}),
    ...(target === undefined ? {} : { relationTo: target }),
  };
}

function toSerializedField(
  field: StoredField,
  singleLocalized: boolean
): SerializedFieldConfig {
  // BUILT from the declared members rather than spread and trimmed. A spread
  // publishes every enumerable property and removes the named one, so the
  // shape a caller receives is whatever the registry happened to store —
  // including `pluginOptions`, which belongs to the field's own plugin and has
  // no business reaching a different one. Constructing means a property is
  // published because it appears here, not because nobody excluded it.
  const serialized: SerializedFieldConfig = {
    type: field.type,
    localized: fieldLocalized(field, singleLocalized),
    ...optionalDetailsOf(field),
  };
  const nested = field.fields;
  if (typeHasNestedFields(field.type) && Array.isArray(nested)) {
    // A nested field is translated by its own flag under the same Single.
    serialized.fields = nested.map((child: StoredField) =>
      toSerializedField(child, singleLocalized)
    );
  }
  return serialized;
}

/**
 * One registry row as this listing describes it. Exported for a reader that
 * takes the rows from the registry itself, so a Single it names is described
 * exactly as the listing describes it.
 */
export function toPluginSingleRecord(
  record: DynamicSingleRecord
): PluginSingleRecord {
  return {
    id: record.id,
    slug: record.slug,
    label: record.label,
    description: record.description ?? undefined,
    // Each stored field reduced to what this surface can promise about it.
    fields: record.fields.map(field =>
      toSerializedField(field, record.localized === true)
    ),
    source: record.source,
    localized: record.localized === true,
    status: record.status === true,
    schemaHash: record.schemaHash,
  };
}

export function wrapSinglesForPlugin(
  registry: SingleRegistryService,
  /**
   * The Singles content service a read goes to, resolved on its first use, so
   * a context that only lists asks nothing of it.
   */
  entries: () => SingleEntryService
): PluginSinglesService {
  return {
    list: async options => {
      const result = await registry.listSingles(options);
      return {
        data: result.data.map(toPluginSingleRecord),
        total: result.total,
      };
    },
    get: (slug, read, opts) => readSingleAsCaller(entries, slug, read, opts),
  };
}

/**
 * A Single's content, read as the caller `opts` names.
 *
 * The caller is resolved by `runAsCalled`, the one rule every plugin service
 * uses (its roles, its key's scope, its person), and pinned for the read, with
 * one access memo and one language list for the whole call, as a collection
 * read through the plugins' services runs. The read itself is the Singles
 * service's own, so its access decision, read hooks and field rules are the
 * ones every other reader of the Single meets; nothing here waives them.
 *
 * `createIfMissing: false` with `whenAbsent: "default"`: a Single nobody has
 * written to answers its default document, built and not stored. Without it
 * the read would insert the Single's row, a first version and a created event,
 * as a side effect of looking.
 */
function readSingleAsCaller(
  entries: () => SingleEntryService,
  slug: string,
  read: PluginSingleReadOptions | undefined,
  opts: ServiceOpts | undefined
): Promise<SingleDocument> {
  return runWithAccessMemo(() =>
    withCurrentLanguages(() =>
      runAsCalled(opts, async resolved => {
        const result = await entries().get(slug, {
          // Spread rather than named one by one, so every part of the caller
          // the resolution decided reaches the read: a hand-written list is a
          // second implementation of what it already answered.
          ...resolved,
          createIfMissing: false,
          whenAbsent: "default",
          // Named only when the plugin named them, so the read's own defaults
          // hold otherwise.
          ...(read?.draft === undefined
            ? {}
            : { includeWorkingDraft: read.draft }),
          ...(read?.status === undefined ? {} : { status: read.status }),
          ...(read?.depth === undefined ? {} : { depth: read.depth }),
        });
        if (!result.success) throw createErrorFromSingleResult(result);
        if (result.data === undefined) {
          // A read asked for the default document answers one when none is
          // stored, so a success without a document is a broken promise from
          // the read below, not a Single that is missing.
          throw NextlyError.internal({
            logContext: {
              reason: "plugin-single-read-no-document",
              single: slug,
            },
          });
        }
        return result.data;
      })
    )
  );
}
