/**
 * What a reader may read of a collection's or a Single's fields, asked of the
 * decisions every read is judged by: the access gate, each field's read rule,
 * asked as a query asks it before it filters, with no entry, and core's
 * hidden-field rule.
 *
 * The reader is the anonymous visitor, for whom public pages are drawn
 * ({@link visitorFields}), unless a caller is named ({@link fieldsReadableBy}):
 * one judge and one walk for both. A hidden field and a password are nobody's.
 *
 * A module of its own because the registry, the gate and the field rules
 * reach the service container: `binding-field-shapes` imports this inside the
 * call, so importing `nextly/runtime` loads none of it.
 *
 * @module runtime/routing/visitor-fields
 */
import {
  callerMayPerform,
  routeVisitorVerdict,
} from "../../auth/access/route-gate-adapters";
import {
  everyLanguage,
  registeredReadLanguagesFor,
  withRuleLanguage,
} from "../../auth/access/rule-language";
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import { getRBACService } from "../../auth/code-access";
import { getCachedNextly } from "../../init";
import {
  anyFieldGroupHasAccessRule,
  callerAccessGrants,
  fieldRuleTarget,
  getFieldFunctions,
  hasFieldAccessRule,
  readableWithoutEntry,
  type FieldFunctions,
} from "../../shared/lib/field-level-registry";

import type { ComponentLevel, FieldReadable } from "./binding-field-shapes";
import {
  declaredFieldsOf,
  expandedDeclaration,
  expandedFields,
  hiddenFieldPaths,
  withoutHidden,
  type SourceEntity,
} from "./declared-fields";
import { isMissOrDenied } from "./miss-or-denied";
import { readAsVisitor } from "./read-as-visitor";

/** A source's field definitions, components expanded, and which of them the reader may read. */
export interface VisitorFields {
  fields: readonly unknown[];
  readable: FieldReadable;
}

/**
 * Runs `operation` with its rules told the language the shapes are for: the
 * one a read in `locale` involves, as a read in it is judged, or every
 * configured language when none is named, as core tells an operation that
 * names none. Set here rather than inherited, so the answer is the same
 * whatever frame the caller happens to be running in.
 *
 * The instance is booted first. The languages are read from its registry,
 * which knows none until it boots, so on a cold process a frame opened before
 * the boot would tell the first call's rules no language at all.
 */
export async function inReadLanguage<T>(
  locale: string | undefined,
  operation: () => Promise<T>
): Promise<T> {
  await getCachedNextly();
  const language =
    locale === undefined ? everyLanguage() : registeredReadLanguagesFor(locale);
  return withRuleLanguage(language, operation);
}

/**
 * Whether the visitor may read any of the source, by the gate a visitor's
 * read is judged by. A read rule's filter lets some entries through, so the
 * visitor reads those. Access that could not be read fails the call rather
 * than answering as if the source were closed.
 */
async function visitorReads(slug: string): Promise<boolean> {
  const verdict = await routeVisitorVerdict(
    "read",
    slug,
    getRBACService(),
    true
  );
  if (verdict.allowed) return true;
  if (verdict.refusal === "failed") throw verdict.error;
  return verdict.refusal === "only-matching-entries";
}

/** Whether the anonymous visitor may do `action` on `slug`; a rule that answers a filter says no. */
export async function visitorMay(
  action: string,
  slug: string
): Promise<boolean> {
  const verdict = await routeVisitorVerdict(action, slug, getRBACService());
  if (!verdict.allowed && verdict.refusal === "failed") throw verdict.error;
  return verdict.allowed;
}

/**
 * Who reads, where it is not the visitor: a signed-in person, or the API key
 * that acts for one, held to the key's own scope and never its owner's rights.
 */
export interface FieldsCaller {
  readonly user: Record<string, unknown> & { readonly id: string };
  /** The key's scope; absent for a person. */
  readonly authenticatedScope?: AuthenticatedScope;
}

/**
 * Whether `caller` may read any of the source, by the gate a read of theirs is
 * judged by, or the visitor where none is named. A caller with no user ID is
 * nobody, and may read nothing.
 */
export function readsAny(
  slug: string,
  caller: FieldsCaller | undefined
): Promise<boolean> {
  return caller === undefined
    ? visitorReads(slug)
    : callerMayPerform(caller.authenticatedScope, "read", slug, {
        id: caller.user.id,
      });
}

/** The rules one entity files its fields' rules under, and what they judge. */
interface RuleLevel {
  registered: Record<string, FieldFunctions> | undefined;
  caller: Parameters<typeof readableWithoutEntry>[1];
}

/**
 * Whether each field along `names`, from `level`, lets the reader read it
 * with no entry given. Only a field's own rule is asked at each step, so a
 * group with one hidden child still shows its others.
 */
async function readableAlong(
  level: RuleLevel,
  names: readonly string[]
): Promise<boolean> {
  let fields = level.registered;
  for (const name of names) {
    const field =
      fields !== undefined && Object.hasOwn(fields, name)
        ? fields[name]
        : undefined;
    const rule = field?.access?.read;
    if (
      rule !== undefined &&
      !(await readableWithoutEntry({ access: { read: rule } }, level.caller))
    ) {
      return false;
    }
    fields = field?.fields;
  }
  return true;
}

/**
 * The reader's answer for one field path: a hidden field never, and
 * otherwise the field's rules where they are filed. A field inside a
 * component is judged by that component's own rules, from its place in the
 * component; the field holding the component was judged when it was reached.
 */
function fieldReader(
  source: SourceEntity,
  hidden: ReadonlySet<string>,
  caller: FieldsCaller | undefined
): FieldReadable {
  // One grants resolver for every level, so the reader is looked up once.
  const grants = callerAccessGrants(caller?.user, caller?.authenticatedScope);
  const levelOf = (
    kind: SourceEntity["kind"] | "fieldGroup",
    slug: string
  ) => ({
    registered: getFieldFunctions(kind, slug),
    caller: {
      ...(caller === undefined ? {} : { user: caller.user }),
      grants,
      target: fieldRuleTarget(kind, slug),
    },
  });
  const own = levelOf(source.kind, source.slug);
  const components = new Map<string, RuleLevel>();
  const componentLevel = (slug: string): RuleLevel => {
    const known = components.get(slug);
    if (known !== undefined) return known;
    const level = levelOf("fieldGroup", slug);
    components.set(slug, level);
    return level;
  };
  return async (path: readonly string[], within?: ComponentLevel) => {
    if (hidden.has(path.join("."))) return false;
    return within === undefined
      ? readableAlong(own, path)
      : readableAlong(componentLevel(within.component), within.path);
  };
}

/**
 * The source's declared fields, expanded as a binding reads them (a group's
 * own fields, a component field's component), whoever may read them, and
 * the timestamps a read of it returns; or `undefined` when there is no such
 * source. What an editor may bind, as opposed to what a visitor may read
 * ({@link visitorFields}).
 */
export async function declaredSource(source: SourceEntity): Promise<
  | {
      readonly fields: VisitorFields["fields"];
      readonly timestamps: readonly ("createdAt" | "updatedAt")[];
    }
  | undefined
> {
  await getCachedNextly();
  return expandedDeclaration(source);
}

/**
 * The source's fields and the visitor's reader for them, or `undefined` when
 * there is no such source or the visitor may read none of it.
 */
export function visitorFields(
  source: SourceEntity
): Promise<VisitorFields | undefined> {
  return fieldsReadableBy(source);
}

/**
 * The source's fields and `caller`'s reader for them, or `undefined` when
 * there is no such source or they may read none of it. Without a `caller` the
 * reader is the anonymous visitor, who may read the least.
 *
 * It says no wherever a yes can't be given: a rule that throws, or that needs
 * the entry to decide, keeps its field from everyone it doesn't let read
 * outright, an owner too.
 */
export async function fieldsReadableBy(
  source: SourceEntity,
  caller?: FieldsCaller
): Promise<VisitorFields | undefined> {
  await getCachedNextly();
  const fields = await expandedFields(source);
  if (fields === undefined || !(await readsAny(source.slug, caller))) {
    return undefined;
  }
  const hidden = await hiddenFieldPaths(source);
  return { fields, readable: fieldReader(source, hidden, caller) };
}

/** Whether any rule may keep a field of `source` from a visitor. */
export const hasFieldReadRules = ({ kind, slug }: SourceEntity): boolean =>
  hasFieldAccessRule(kind, slug, "read") || anyFieldGroupHasAccessRule("read");

type Document = Readonly<Record<string, unknown>>;

/**
 * The stored documents that decide which fields of `document` a visitor may
 * read, their field rules enforced and nothing else: whoever read it had its
 * document already. Read again, since a rule is judged on the stored values
 * and a field's read hook may since have changed them.
 *
 * One decides: its pending change where `document` is one, and otherwise what
 * is published in the page's language. `status` is not asked, since a page
 * that a due release made public still says it is a draft. Where nothing is
 * published in that language, what is saved in it and what is published in
 * another decide together, since `document` may be either: a preview of the
 * one, or the other read by a route that names the language it is for. A
 * page read in its fallback language says so, and is judged in that one.
 */
async function storedForVisitor(
  { kind, slug }: SourceEntity,
  document: Document,
  locale: string | undefined,
  preview: boolean
): Promise<readonly Document[]> {
  const nextly = await getCachedNextly();
  const { id, _isWorkingDraft: pending } = document;
  // A page never saved has no rule to be judged by yet, nor any visitor.
  const unsaved = preview ? [document] : [];
  if (kind === "collection" && id == null) return unsaved;
  const read = async (version: {
    status: "published" | "all";
    draft?: boolean;
    wholeDocumentFallback?: boolean;
  }): Promise<Document[]> => {
    const asked = {
      ...version,
      ...(locale === undefined ? {} : { locale }),
      depth: 0,
      overrideAccess: true,
      enforceFieldAccess: true,
      // Asked as nobody, whatever the instance was given.
      user: undefined,
      actor: undefined,
      fieldAccessUser: undefined,
    };
    try {
      const stored = await (kind === "single"
        ? nextly.findSingle({ slug, createIfMissing: false, ...asked })
        : nextly.findByID({ collection: slug, id: String(id), ...asked }));
      return stored === null ? [] : [stored];
    } catch (error) {
      if (isMissOrDenied(error)) return [];
      throw error;
    }
  };
  const saved = () => read({ status: "all", draft: true });
  if (pending === true) return saved();
  const own = await read({ status: "published" });
  if (own.length > 0) return own;
  const other = await read({
    status: "published",
    wholeDocumentFallback: true,
  });
  const both = [...other, ...(await saved())];
  return both.length > 0 ? both : unsaved;
}

/**
 * `document` as a visitor may read its fields, whoever read it: the stored
 * documents that decide it, their rules enforced, where the source has any,
 * and without the hidden fields. A field is a visitor's to read where every
 * one of them holds it. None where there is no such document, or for a source
 * the registry does not hold, whose fields nothing can judge.
 */
export async function documentsForVisitor(
  source: SourceEntity,
  document: Document,
  locale: string | undefined,
  preview: boolean
): Promise<readonly Document[]> {
  const { _locale: readIn } = document;
  const language = typeof readIn === "string" ? readIn : locale;
  // Nextly's start, awaited first, is what installs the rules.
  return readAsVisitor(() =>
    inReadLanguage(language, async () => {
      if ((await declaredFieldsOf(source)) === undefined) return [];
      const seen = hasFieldReadRules(source)
        ? await storedForVisitor(source, document, language, preview)
        : [document];
      const hidden = await hiddenFieldPaths(source);
      return seen.map(each => withoutHidden({ ...each }, hidden));
    })
  );
}
