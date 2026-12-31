/**
 * The field update rules of the components a document holds — inline, in a row of a repeater or
 * in a group, and each one the document holds at its top level: each declared on the component,
 * and registered under it, so the document's own rules never reach them. Asked of the body a
 * save would send, as that save asks them.
 *
 * @experimental
 *
 * @module domains/i18n/pipeline/component-field-access
 */
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import type { FieldConfig } from "../../../collections/fields/types";
import { getService } from "../../../di";
import { detachData } from "../../../shared/lib/detach";
import {
  anyFieldGroupHasAccessRule,
  applyFieldWriteAccess,
  type callerAccessGrants,
  type FieldPlace,
} from "../../../shared/lib/field-level-registry";
import type { UserContext } from "../../collections/services/collection-types";
import {
  applyInlineFieldGroupWriteAccess,
  fieldGroupWritesRefused,
  keepDeniedAtStoredOnUpdate,
  keepDeniedFieldGroupsInDraft,
  type StoredFieldGroupsInLanguages,
  unreadBy,
} from "../../field-groups/field-group-write-access";
import { resolveComponentFieldMap } from "../../versions/tag-component-types";

/** The collection or Single a body is of. */
interface DocumentKind {
  readonly kind: "collection" | "single";
  readonly slug: string;
}

/** Who a body is judged as: never trusted code, which no rule is asked of. */
interface RuleCaller {
  user?: UserContext;
  authenticatedScope?: AuthenticatedScope;
  /** Their grants, where another judgment of the same body looks them up too. */
  grants?: ReturnType<typeof callerAccessGrants>;
}

/** A body, and the document it is written over where it is an update's. */
interface JudgedBody {
  readonly data: Record<string, unknown>;
  readonly stored: Record<string, unknown>;
  /** The stored document in each of its languages: what is removed is removed from them all. */
  readonly storedIn?: StoredFieldGroupsInLanguages;
  /** The live document, for a body that waits beside it as a draft. */
  readonly live?: Record<string, unknown>;
}

/** The fields a document's collection or Single declares, as it is registered. */
async function declaredFields({
  kind,
  slug,
}: DocumentKind): Promise<readonly FieldConfig[]> {
  const record =
    kind === "collection"
      ? await getService("collectionRegistryService").getCollectionBySlug(slug)
      : await getService("singleRegistryService").getSingleBySlug(slug);
  return record?.fields ?? [];
}

/** What `caller` may write, as the passes over a document's components take it. */
const accessOf = ({ user, authenticatedScope, grants }: RuleCaller) => ({
  overrideAccess: false,
  user,
  authenticatedScope,
  grants,
});

/**
 * Removes from `data`, in place, each field of a component held inline that the caller may not
 * change. `data` holds containers as values. Nothing is read where no component has such a rule.
 * An instance of a component the document holds at its top level is judged here too, as the
 * component's own save judges the values it writes: the body is given as what is stored, so an
 * instance sent with its id is judged as the update of that row, which is what a save of the
 * document's text in one language writes.
 */
export async function applyComponentUpdateRules(
  document: DocumentKind,
  caller: RuleCaller,
  data: Record<string, unknown>
): Promise<void> {
  if (!anyFieldGroupHasAccessRule("update")) return;
  await applyInlineFieldGroupWriteAccess({
    data,
    fields: await declaredFields(document),
    source: getService("fieldGroupDataService"),
    operation: "update",
    access: accessOf(caller),
    stored: data,
    inlineOnly: false,
  });
}

/**
 * What the components' own rules refuse of a body: each field of a component in it, by its place,
 * as the save of it asks them (`fieldGroupWritesRefused`). `stored` is the document an update writes
 * over, none for a new one, and `shown` the document as the caller reads it.
 */
export async function componentWritesRefused(
  document: DocumentKind,
  caller: RuleCaller,
  { data, stored, storedIn }: Pick<JudgedBody, "data"> & Partial<JudgedBody>,
  shown: () => Promise<Record<string, unknown> | null>
): Promise<readonly FieldPlace[]> {
  return fieldGroupWritesRefused(
    {
      data,
      fields: await declaredFields(document),
      source: getService("fieldGroupDataService"),
      access: accessOf(caller),
      stored,
      storedIn,
    },
    shown
  );
}

/**
 * An update's body as its save leaves it once the field rules have judged it, the document's own and
 * its components' (`keepDeniedAtStoredOnUpdate`): with each row and each instance put back that the
 * caller may not take away. One that waits as a draft has the instances in it judged as well
 * (`keepDeniedFieldGroupsInDraft`), which no save of their own judges then. `id` is the document's,
 * as stored.
 */
export async function bodyLeftByRules(
  { kind, slug, id }: DocumentKind & { readonly id: string | undefined },
  caller: RuleCaller,
  { data, stored, storedIn, live }: JudgedBody
): Promise<Record<string, unknown>> {
  const access = accessOf(caller);
  const left = detachData(data);
  const fields = await declaredFields({ kind, slug });
  const source = getService("fieldGroupDataService");
  // What the caller may not read stays in what is written whole.
  const unread = await unreadBy({
    entity: { kind, slug },
    id,
    stored: () => Promise.resolve(detachData(stored)),
    fields,
    source,
    access,
  });
  const { putBack } = await keepDeniedAtStoredOnUpdate({
    data: left,
    stored,
    storedIn,
    fields,
    source,
    access,
    unread,
    // Told of what stays, whatever a list also adds.
    idlessCopies: "keep",
    ownRules: (document, entry) =>
      applyFieldWriteAccess({
        ...access,
        kind,
        slug,
        data: document,
        operation: "update",
        id,
        entry,
      }),
  });
  if (live !== undefined) {
    await keepDeniedFieldGroupsInDraft({
      draft: left,
      replaces: stored,
      live,
      names: Object.keys(left),
      fields,
      fieldGroupFields:
        unread?.fieldGroupFields ??
        (await resolveComponentFieldMap([...fields], fieldsOfGroup)),
      access,
      storedIn,
      putBack,
    });
  }
  return left;
}

const fieldsOfGroup = (slug: string): Promise<FieldConfig[] | null> =>
  getService("fieldGroupDataService").getComponentFields(slug);

/**
 * Takes from `data`, in place, what the caller may not give a component that is made with what holds
 * it, in a group or a list among `fields`: as the save of a new document, or of a new instance, does.
 */
export function applyInlineCreateRules(
  data: Record<string, unknown>,
  fields: readonly FieldConfig[],
  caller: RuleCaller
): Promise<void> {
  return applyInlineFieldGroupWriteAccess({
    data,
    fields,
    source: getService("fieldGroupDataService"),
    operation: "create",
    access: accessOf(caller),
  });
}
