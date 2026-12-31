/**
 * What `content.create` and `content.update` do: each looks at the entry as the person, has the
 * input checked against it, and saves what the check completed, as a draft. That it stays one is
 * held by the handle the run is given (`savesDraftsOnly`), and here only told earlier where it is
 * certain already.
 *
 * An update names the revision it was made from. It is refused where the entry has moved on, or
 * where somebody has it open in the admin: a look alone, since no save reads the editing lock. The
 * save itself is held to the revision the plan read, by the run path.
 *
 * Every value in an answer comes from the reads here, never from what the check completed, which
 * can hold fields that are hidden.
 *
 * Loaded when one of the two is planned or runs, never with the command line.
 *
 * @module operations/core/content/write
 * @experimental
 */
import { printable } from "../../../cli/render/printable";
import { container } from "../../../di/container";
import { getService } from "../../../di/service-access";
import type { DocumentLockService } from "../../../domains/document-lock";
import type { CheckedInput } from "../../../domains/schema/describe/check-input";
import { entryCheckedBy } from "../../../domains/schema/describe/checked-entry";
import type { ChangedText } from "../../../domains/schema/describe/given-texts";
import type { InputProblem } from "../../../domains/schema/describe/input-places";
import { changesSinceStartedFrom } from "../../../domains/versions/recovery-point-changes";
import { shownByDueRelease } from "../../../domains/versions/shown-by-due-release";
import {
  type DecodedVersion,
  NEW_DOCUMENT_VERSION,
  storedVersionOf,
} from "../../../domains/versions/stale-version";
import { NextlyError } from "../../../errors/nextly-error";
import type {
  StaleVersionPublicData,
  ValidationPublicData,
} from "../../../errors/public-data";
import { isPublicState } from "../../../lib/content-states";
import { canonicalJson } from "../../../shared/lib/canonical-json";
import { convertRichTextToMarkdown } from "../../../shared/lib/rich-text-markdown";
import { shownText } from "../../../shared/lib/shown-text";
import type {
  OperationContext,
  OperationDraftTarget,
  OperationPlan,
  OperationPlanDraft,
  OperationRunContext,
} from "../../definition";
import { refusal } from "../../run/refusal";

import { declaredNames, type DeclaredNames } from "./field-names";
import {
  goneTexts,
  losesLooks,
  saysAnything,
  shareLeft,
  type GoneText,
} from "./gone-texts";
import type {
  ContentItem,
  CreateInput,
  SavedOutput,
  UpdateInput,
} from "./input";
import { keptTexts, type EntryOfTexts } from "./kept-texts";
import { plannedToGoLive } from "./planned-release";
import {
  asJson,
  contentOf,
  isNotTheirs,
  languageOf,
  noSuchContent,
  PLAINLY,
  readOne,
  THE_DRAFT,
  type Content,
  type Named,
} from "./read";
import {
  changedFields,
  changeLines,
  lostFormatting,
  lostLine,
  missingLines,
  removedBlocks,
  whenSeen,
} from "./saved-changes";
import { wholeGroups } from "./whole-groups";

/** How many problems one answer tells; it says how many more there are. */
const PROBLEMS_SAID = 20;

type Input = CreateInput | (UpdateInput & { readonly fields?: ContentItem });

/** What is to be saved, and what it is saved over. */
interface Looked {
  readonly nextly: Content;
  readonly named: Named;
  readonly names: DeclaredNames;
  readonly locale: { readonly locale?: string };
  /** The entry as the person reads it, its waiting draft in place; none for a new one. */
  readonly before: ContentItem | undefined;
  readonly checked: Extract<CheckedInput, { kind: "checked" }>;
  /** The texts that couldn't be had back, each with why. */
  readonly forGood: readonly TextForGood[];
  /** When a release that is planned already publishes this draft, where one does. */
  readonly goesLiveAt: string | undefined;
}

const namedOf = (input: Input): Named =>
  "single" in input && input.single !== undefined
    ? { single: input.single }
    : {
        collection: input.collection,
        ...("id" in input && input.id !== undefined ? { id: input.id } : {}),
      };

/** The entry or Single as the person reads it, its waiting draft in place, or none. */
async function readNow(
  nextly: Content,
  named: Named,
  locale: Looked["locale"]
): Promise<ContentItem | undefined> {
  try {
    const found = await readOne(nextly, named, {
      ...PLAINLY,
      ...locale,
      ...THE_DRAFT,
      fallbackLocale: false,
    });
    return found === null ? undefined : asJson(found);
  } catch (error) {
    throw isNotTheirs(error) ? noSuchContent(named) : error;
  }
}

const idOf = (item: object | undefined): string => {
  const { id } = (item ?? {}) as { id?: unknown };
  return typeof id === "string" ? id : "";
};

const revOf = (item: ContentItem | undefined): string | undefined =>
  typeof item?._rev === "string" ? item._rev : undefined;

/** `at` as a person reads it: the time, with the day where it isn't today. */
function timeOf(at: Date, now = new Date()): string {
  const [day, time] = at.toISOString().split("T");
  const isToday = day === now.toISOString().split("T")[0];
  return `${isToday ? "" : `${day} `}${time.slice(0, 5)} UTC`;
}

// ============================================================
// Why nothing is saved
// ============================================================

const READ_AGAIN =
  "Read it again with draft, then make your change on that and give its _rev.";

/** Refuses a change that names no revision, or another than the entry has now. */
async function assertRevision(
  context: OperationContext,
  input: UpdateInput,
  names: DeclaredNames,
  before: ContentItem | undefined
): Promise<void> {
  const { rev, locale } = input;
  const current = revOf(before);
  if (rev === undefined) {
    throw refusal(
      new NextlyError({
        code: "VERSION_REQUIRED",
        publicMessage:
          before === undefined
            ? `Nobody has opened this Single yet. Give ${NEW_DOCUMENT_VERSION} as rev to make its first draft.`
            : "Read it with draft first and give its _rev as rev, so that no later change of somebody else is overwritten.",
        logContext: { reason: "content-update-without-rev" },
      })
    );
  }
  if (rev === (before === undefined ? NEW_DOCUMENT_VERSION : current)) return;
  const id = typeof before?.id === "string" ? before.id : undefined;
  const given = storedVersionOf(rev);
  const another = ofAnotherLanguage(rev, given, storedVersionOf(current));
  if (another !== undefined) throw refusal(another);
  const change =
    id === undefined || given === undefined
      ? undefined
      : await changesSinceStartedFrom(getService("adapter"), {
          scopeKind: names.source.kind,
          slug: names.source.slug,
          entryId: id,
          given,
          locale: locale ?? Object.keys(given.languages)[0] ?? null,
          reader: { trusted: false, ...readerOf(context) },
        });
  const tellsRevision = context.byAgent !== true;
  const stale = staleRevision(rev, current, change, tellsRevision);
  throw refusal(tellsRevision ? stale : withoutRevision(stale));
}

/** The refusal of a revision read in another language than the change is in; undefined for any other. */
function ofAnotherLanguage(
  rev: string,
  given: DecodedVersion | undefined,
  current: DecodedVersion | undefined
): NextlyError | undefined {
  const of = Object.keys(given?.languages ?? {});
  const now = Object.keys(current?.languages ?? {});
  if (of.length === 0 || now.length === 0) return undefined;
  if (of.some(each => now.includes(each))) return undefined;
  return new NextlyError({
    code: "STALE_VERSION",
    publicMessage: `The revision ${rev} is of another language (${of.join(", ")}), and this change is in ${now.join(", ")}. Read the entry in ${now.join(", ")} with draft, then make your change on that and give its _rev.`,
    logContext: { reason: "content-update-revision-of-another-language" },
  });
}

/**
 * `error` without the revision the entry has now, for an agent: given it, one can send its change
 * again over work it hasn't read.
 */
function withoutRevision(error: NextlyError): NextlyError {
  const { currentVersion: now, ...told } = (error.publicData ??
    {}) as Partial<StaleVersionPublicData>;
  return new NextlyError({
    code: error.code,
    // The save's own refusal says it in its words.
    publicMessage:
      now !== undefined && error.publicMessage.includes(now)
        ? `Somebody saved this since you read it. ${READ_AGAIN}`
        : error.publicMessage,
    publicData: told,
    logContext: error.logContext,
  });
}

/** Who is told of a change: the person the run acts as. */
const readerOf = ({ access }: OperationContext) => ({
  user: access.kind === "person" ? { id: access.person.id } : undefined,
});

function staleRevision(
  rev: string,
  current: string | undefined,
  change: StaleVersionPublicData | undefined,
  /** Whether the revision it has now is said. */
  tellsRevision: boolean
): NextlyError {
  const { changedBy, changedAt } = change ?? {};
  // Who changed it isn't always known; the revision it has now is.
  const told: StaleVersionPublicData | undefined =
    change ?? (current === undefined ? undefined : { currentVersion: current });
  const who =
    typeof changedBy?.name === "string" ? `${changedBy.name} changed` : "";
  const when =
    changedAt === undefined ? "" : ` at ${timeOf(new Date(changedAt))}`;
  const what =
    current === undefined
      ? "It has no content yet, so it has no such revision."
      : `${who === "" ? `It has changed since then${when}` : `${who} it${when}`}${tellsRevision ? `, and its revision is ${current} now` : ""}.`;
  return new NextlyError({
    code: "STALE_VERSION",
    publicMessage: `This change was made from revision ${rev}. ${what} ${READ_AGAIN}`,
    ...(told === undefined ? {} : { publicData: told }),
    logContext: { reason: "content-update-stale" },
  });
}

/** Refuses a change of an entry that somebody has open in the admin. */
async function assertNotOpen(
  { access }: OperationContext,
  { source }: DeclaredNames,
  before: ContentItem | undefined
): Promise<void> {
  if (typeof before?.id !== "string") return;
  const locks = container.get<DocumentLockService>("documentLockService");
  const holder = await locks.read({
    scopeKind: source.kind,
    slug: source.slug,
    entryId: before.id,
  });
  if (holder === undefined) return;
  const isOwn = access.kind === "person" && holder.ownerId === access.person.id;
  const since = timeOf(new Date(Date.now() - holder.heldForSeconds * 1_000));
  const name = printable(holder.ownerLabel ?? "Somebody");
  throw refusal(
    NextlyError.conflict({
      reason: "state",
      message: isOwn
        ? `You have it open in the admin since ${since}. Close it there, then try again.`
        : `${name} has it open in the admin since ${since}. Try later, or ask them to close it.`,
      data: { draftRefusal: "open-in-admin" },
      logContext: { reason: "locked" },
    })
  );
}

/** Refuses a save that is certain to change what visitors see. */
function assertStaysDraft(
  source: { readonly publishes: boolean; readonly keepsDrafts: boolean },
  before: ContentItem | undefined
): void {
  const { status } = before ?? {};
  const isLive = typeof status === "string" && isPublicState(status);
  if (source.publishes && (!isLive || source.keepsDrafts)) return;
  throw refusal(
    NextlyError.conflict({
      reason: "state",
      message: source.publishes
        ? "This entry is published, and changes of published entries aren't kept as drafts here, so visitors would see this one at once. Only drafts can be saved this way: change it in the admin, or turn drafts on for it."
        : "Nothing can be saved as a draft here: Draft/Published is off, so visitors would see the change at once. Change it in the admin, or turn Draft/Published on.",
      data: { draftRefusal: "would-go-live" },
      logContext: { reason: "save-would-go-live" },
    })
  );
}

/**
 * Refuses a change of an entry that a release shows visitors already: its time has come, and it
 * hasn't run yet. The save refuses it too, so a dry run says so. A change that waits beside a live
 * entry is held all the same.
 */
async function assertNotShown(
  { kind, slug }: DeclaredNames["source"],
  keepsDrafts: boolean,
  before: ContentItem | undefined
): Promise<void> {
  const { id, status } = before ?? {};
  if (typeof id !== "string") return;
  const isLive = typeof status === "string" && isPublicState(status);
  if (isLive && keepsDrafts) return;
  const isShown = await shownByDueRelease(getService("adapter"), {
    scopeKind: kind,
    scopeSlug: slug,
    entryId: id,
  });
  if (!isShown) return;
  throw refusal(
    NextlyError.conflict({
      reason: "state",
      message:
        "A release whose time has come shows this entry to visitors already, so they would see the change at once. Make it in the admin, or once the release has run.",
      data: { draftRefusal: "would-go-live" },
      logContext: { reason: "save-would-go-live" },
    })
  );
}

/** A text that would be written over for good, with the start of what it says now. */
interface TextForGood extends InputProblem {
  readonly saysNow: string;
}

/** How much of such a text a person is shown to know it by. */
const OLD_TEXT_SHOWN = 300;

const ALL_THE_SAME =
  "to do it all the same, --replace-for-good, given at a terminal on the site's own machine";

/** How else a text can be changed than for good, by what the change does to it. */
const FOR_GOOD_NEEDS = {
  richText: `edits, which change only what they name; ${ALL_THE_SAME}`,
  plain: `somebody to change it in the admin; ${ALL_THE_SAME}`,
  container: `what holds it left where it is; ${ALL_THE_SAME}`,
} as const;

/**
 * Refuses to write over a text for good but at a terminal on this machine, with no coding tool known
 * to make the run (`atTerminal`): an API key, an AI app and every run through a site's door are
 * refused, whatever the approval rules and the person behind them allow. That a terminal is there is
 * all that can be told, not who sits at it. Asked first, so a dry run says so too.
 */
function assertMayAskForGood(
  { atTerminal }: OperationContext,
  input: Input
): void {
  if (atTerminal === true || !asksForGood(input)) return;
  throw refusal(
    new NextlyError({
      code: "FORBIDDEN",
      publicMessage:
        "A text is written over for good (--replace-for-good) only at a terminal on the site's own machine, where the command line asks first, and not where a coding tool says that it runs the command. Nothing was saved. Change parts of the text with richText and its edits instead, or change it in the admin.",
      publicData: { draftRefusal: "for-a-person" },
      logContext: { reason: "content-replace-for-good-not-at-a-terminal" },
    })
  );
}

const asksForGood = (input: Input): boolean =>
  "replaceForGood" in input && input.replaceForGood === true;

type Kept = ReturnType<typeof keptTexts>;

/** The start of what a text says, for a person to know it by. */
const startOf = (text: unknown): string =>
  shownText(
    typeof text === "string" ? text : convertRichTextToMarkdown(text),
    OLD_TEXT_SHOWN
  ) ?? "nothing that can be shown as text";

/** How much of the words of a draft left waiting a change must leave, to be a change of it. */
const LEFT_OF_IT = 0.5;

/** Why a text that a change leaves so would be gone, or undefined where enough of it is left. */
function whyGone(
  { text, now, isNamed }: GoneText,
  /** The looks the change says it loses; undefined where nothing says so. */
  lost: readonly string[] | undefined,
  waits: boolean
): string | undefined {
  if (!saysAnything(text)) return undefined;
  if (!isNamed) {
    return "What this takes away holds a text that couldn't be had back.";
  }
  const looks =
    lost === undefined || lost.length === 0
      ? ""
      : ` Formatting that would go: ${lost.join("; ")}.`;
  if (waits && shareLeft(text, now) < LEFT_OF_IT) {
    return `A draft somebody left waiting would be written over here, and its text couldn't be had back.${looks}`;
  }
  if (!saysAnything(now)) {
    return `Nothing of this text would be left, and it couldn't be had back.${looks}`;
  }
  const losesAny = lost === undefined ? losesLooks(text, now) : lost.length > 0;
  return losesAny
    ? `No version of this entry keeps this text, so what it loses couldn't be had back.${looks}`
    : undefined;
}

/**
 * Every text of `entry` that the change takes for good, each once: what is stored compared with what
 * is to be saved, however the change was given (`goneTexts`). One is, where it stands nowhere else and
 *
 * - nothing of it is left, or it goes with a row or a group;
 * - it loses formatting, or a block such as an image that the change doesn't name;
 * - it is in a draft somebody left waiting, and less than half of its words are left.
 *
 * Any other new text over an old one is what a change is for, versions or not. Which text went with a
 * row or a group isn't shown, for it may be one the person can't read.
 */
async function writtenOverForGood(
  { data, texts, isChanged }: Looked["checked"],
  removeRows: readonly string[],
  fields: DeclaredNames["fields"],
  entry: EntryOfTexts | undefined
): Promise<TextForGood[]> {
  if (entry === undefined || !isChanged) return [];
  const kept: Kept = keptTexts(entry);
  const after = canonicalJson(data) ?? "";
  const found: TextForGood[] = [];
  const stored = await kept.stored();
  for (const gone of goneTexts(stored, data, fields, removeRows)) {
    const given = givenAs(texts, gone);
    const path = given?.place ?? gone.path;
    if (found.some(each => each.path === path)) continue;
    const lost = given && lostFormatting([given]).map(lostLine);
    const message = whyGone(gone, lost, kept.waits);
    if (message === undefined) continue;
    // One that is only moved is in what is saved.
    const said = canonicalJson(gone.text) ?? "";
    if (after.includes(said) || (await kept.has(gone.text))) continue;
    const isPlain = typeof gone.text === "string";
    found.push({
      path,
      code: "TEXT_NOT_KEPT",
      message,
      needs:
        FOR_GOOD_NEEDS[
          !gone.isNamed ? "container" : isPlain ? "plain" : "richText"
        ],
      saysNow: gone.isNamed
        ? startOf(gone.text)
        : "a text that isn't shown here; look at it in the admin first",
    });
  }
  return found;
}

/** The change the check read of the text `gone`, as Markdown or in parts; none for any other. */
function givenAs(
  texts: readonly ChangedText[],
  { path, text, now, isNamed }: GoneText
): ChangedText | undefined {
  if (!isNamed || typeof text === "string") return undefined;
  const said = canonicalJson(text);
  const says = canonicalJson(now);
  const alike = texts.filter(
    ({ before, change }) =>
      canonicalJson(before) === said && canonicalJson(change.value) === says
  );
  // One item that may be of several field groups is given by another path than it is kept under.
  // Of two texts that said the same and say the same now, either tells what was lost.
  return alike.find(({ field }) => field === path) ?? alike[0];
}

/**
 * Refuses a run that writes over what couldn't be had back, unless it was asked to, and the person
 * was shown each such text and said yes to it (`plan`).
 */
function assertMayReplace(
  input: Input,
  { forGood }: Looked,
  plan: OperationPlan | null
): void {
  const { forGood: shown } = plan?.target ?? {};
  const unasked = asksForGood(input)
    ? forGood.filter(
        ({ path }) => !(Array.isArray(shown) && shown.includes(placeIn(path)))
      )
    : forGood;
  if (unasked.length > 0) throw refusal(refusedInput(unasked));
}

/**
 * The groups given whole that say too little (`wholeGroups`), but for those the check knows no
 * field of that name for: whether there is one isn't said.
 */
function saidTooLittle(
  fields: ContentItem,
  names: DeclaredNames,
  waits: boolean,
  { problems }: Looked["checked"]
): InputProblem[] {
  const unknown = problems.flatMap(({ path, code }) =>
    code === "UNKNOWN_FIELD" ? [path] : []
  );
  return wholeGroups(fields, names.fields, waits).filter(
    ({ path }) =>
      !unknown.some(
        each =>
          path === each ||
          path.startsWith(`${each}.`) ||
          path.startsWith(`${each}[`)
      )
  );
}

/** A problem's place as the input was given: what isn't of `fields` stands beside them. */
const placeIn = (path: string): string =>
  /^(richText|removeRows)\[/.test(path)
    ? path
    : path === ""
      ? "fields"
      : `fields.${path}`;

/** The refusal of an input with something wrong in it, each thing by its place. */
function refusedInput(
  problems: readonly InputProblem[],
  cause?: Error
): NextlyError {
  const errors = problems
    .slice(0, PROBLEMS_SAID)
    .map(({ path, code, message, needs }) => ({
      path: placeIn(path),
      code,
      message,
      ...(needs === undefined ? {} : { needs }),
    }));
  const more = problems.length - errors.length;
  return NextlyError.validation({
    errors:
      more > 0
        ? [
            ...errors,
            {
              path: "",
              code: "MORE_PROBLEMS",
              message: `There are ${more} more. Correct these first.`,
            },
          ]
        : errors,
    logContext: { reason: "content-input-refused" },
    ...(cause === undefined ? {} : { cause }),
  });
}

// ============================================================
// Looking, and saving
// ============================================================

/**
 * The entry or Single a change is made to, as the person reads it, its waiting draft in place: none
 * for a new one. Refused where it has moved on since the revision given, or somebody has it open.
 */
async function openedFor(
  context: OperationContext,
  input: Input
): Promise<Pick<Looked, "nextly" | "named" | "names" | "locale" | "before">> {
  const nextly = contentOf(context);
  const named = namedOf(input);
  const names = await declaredNames(
    named.single === undefined
      ? { kind: "collection", slug: named.collection ?? "" }
      : { kind: "single", slug: named.single }
  );
  const locale = languageOf(input.locale);
  const isNew = named.single === undefined && named.id === undefined;
  const before = isNew ? undefined : await readNow(nextly, named, locale);
  if (!isNew) {
    const update = input as UpdateInput;
    await assertRevision(context, update, names, before);
    await assertNotOpen(context, names, before);
  }
  return { nextly, named, names, locale, before };
}

/**
 * The entry a change of its draft is composed on, once nothing stands in the way of one: as it is
 * stored, without what the person may not read. What they read may be a read hook's, which would be
 * saved in the place of what is stored.
 */
export async function openDraft(
  context: OperationContext,
  input: OperationDraftTarget
): Promise<ContentItem> {
  const { nextly, named, locale } = await openedFor(context, input);
  const answer = await nextly.fields.check({
    collection: input.collection,
    id: input.id,
    ...locale,
    data: {},
  });
  const entry = entryCheckedBy(mayBeChecked(named, answer));
  if (entry === undefined) throw noSuchContent(named);
  return { ...entry };
}

/** What the check of a change found, or the refusal of a change this person may not make. */
function mayBeChecked(named: Named, checked: CheckedInput): Looked["checked"] {
  if (checked.kind === "not-allowed") {
    throw refusal(
      NextlyError.forbidden({
        publicData: { draftRefusal: "not-allowed" },
        logContext: { reason: "content-save-not-allowed" },
      })
    );
  }
  if (checked.kind !== "checked") throw noSuchContent(named);
  return checked;
}

/**
 * Who asks for a change of a draft, where it isn't this module's own operations: an operation of a
 * plugin's (`context.drafts`), whose values are of the plugin's own field types. Those are then told
 * of the change as the save tells them, where a change made by field names is held to less: it may
 * give a type no value that only some may change.
 */
export interface ChangeOfAPlugins {
  readonly typesToldOfSave: true;
}

/** Looks at what is there, and has the input checked against it: nothing is changed. */
async function look(
  context: OperationContext,
  input: Input,
  asked?: ChangeOfAPlugins
): Promise<Looked> {
  assertMayAskForGood(context, input);
  const opened = await openedFor(context, input);
  const { nextly, named, names, locale, before } = opened;
  const source =
    named.single === undefined
      ? { collection: named.collection ?? "" }
      : { single: named.single };
  const described = await nextly.fields.describe(source);
  if (described.kind !== "described") throw noSuchContent(named);
  assertStaysDraft(described.source, before);
  await assertNotShown(names.source, described.source.keepsDrafts, before);
  const { richText, removeRows } = input as UpdateInput;
  const answer = await nextly.fields.check({
    ...source,
    ...(named.id === undefined ? {} : { id: named.id }),
    ...locale,
    data: input.fields ?? {},
    ...(richText === undefined ? {} : { richText }),
    ...(removeRows === undefined ? {} : { removeRows }),
    ...asked,
  } as Parameters<Content["fields"]["check"]>[0]);
  const checked = mayBeChecked(named, answer);
  const { status } = before ?? {};
  const waits =
    described.source.keepsDrafts &&
    typeof status === "string" &&
    isPublicState(status);
  const problems = [
    ...saidTooLittle(input.fields ?? {}, names, waits, checked),
    ...checked.problems,
  ];
  if (problems.length > 0) throw refusedInput(problems);
  return {
    ...opened,
    checked,
    forGood: await writtenOverForGood(
      checked,
      removeRows ?? [],
      names.fields,
      before && {
        source: names.source,
        before,
        locale: input.locale,
        keepsDrafts: described.source.keepsDrafts,
      }
    ),
    goesLiveAt:
      before &&
      (await plannedToGoLive(names.source, idOf(before), input.locale)),
  };
}

/** What is saved, in a line: the entry or Single, and the language where one was named. */
function whatIsSaved({ named, names, before, locale }: Looked): string {
  const { slug } = names.source;
  const what =
    named.single !== undefined
      ? `the Single ${slug}`
      : before === undefined
        ? `a new entry of ${slug}`
        : `the entry ${named.id} of ${slug}`;
  return locale.locale === undefined ? what : `${what} in ${locale.locale}`;
}

/** How many texts that would go for good a plan has a line for, where nobody is asked about them. */
const FOR_GOOD_LINES = 100;

/**
 * A plan's lines about the texts that would go for good. Whoever is asked about them is shown each.
 * Otherwise the last line counts those left out, whose places the answer's `forGood` has.
 */
function forGoodLines(
  forGood: readonly TextForGood[],
  isAsked: boolean
): string[] {
  if (isAsked) {
    return forGood.map(
      ({ path, message, saysNow }) =>
        `${placeIn(path)}: ${message} It says now: ${saysNow}`
    );
  }
  const more = forGood.length - FOR_GOOD_LINES;
  return [
    ...forGood
      .slice(0, FOR_GOOD_LINES)
      .map(
        ({ path, message }) =>
          `${placeIn(path)}: ${message} The run needs --replace-for-good for it, given at a terminal.`
      ),
    ...(more > 0 ? [`And ${more} more like these.`] : []),
  ];
}

/** What the save would do, from the same look the save itself makes first. */
export async function planSave(
  context: OperationContext,
  input: Input,
  asked?: ChangeOfAPlugins
): Promise<OperationPlanDraft> {
  const looked = await look(context, input, asked);
  const { named, names, before, forGood } = looked;
  const { slug } = names.source;
  const rev = revOf(before);
  const what = whatIsSaved(looked);
  const { isChanged } = looked.checked;
  const foretold = answerOf(looked, asSaved(looked), {
    saved: isChanged ? "not yet" : "nothing",
  });
  const isAsked = asksForGood(input);
  return {
    foretold,
    steps: isChanged
      ? [
          `Save ${what} as a draft. ${whenSeen(foretold)}`,
          ...changeLines(foretold),
          ...missingLines(foretold),
          ...forGoodLines(forGood, isAsked),
        ]
      : [`Save nothing: ${what} says all of this already.`],
    triggers: [],
    target: {
      ...named,
      rev: rev ?? null,
      locale: input.locale ?? null,
      forGood: forGood.map(({ path }) => placeIn(path)),
    },
    ...(rev === undefined
      ? {}
      : {
          version:
            named.single === undefined
              ? { collection: slug, id: named.id ?? "", rev }
              : { single: named.single, rev },
        }),
    // What the run asks for decides, not only what is found: the text a run may write over for good
    // is looked for again when it saves.
    removesForGood: isAsked,
    ...(isAsked && isChanged && forGood.length > 0
      ? {
          asks:
            forGood.length === 1
              ? "Write over this text for good?"
              : `Write over these ${forGood.length} texts for good?`,
        }
      : {}),
    summary: {
      action: before === undefined ? "Create" : "Change",
      count: 1,
      unit: { one: "draft", other: "drafts" },
      detail: printable(what),
    },
  };
}

/** The codes of a save's refusals that something named would put right. */
const PUT_RIGHT: ReadonlySet<string> = new Set([
  "STALE_VERSION",
  "VERSION_REQUIRED",
  "CONFLICT",
]);

/** Saves what `looked` holds, and answers the entry's ID. */
async function save(looked: Looked, byAgent: boolean): Promise<string> {
  const { nextly, named, locale, checked, before } = looked;
  const { data } = checked;
  try {
    if (named.single !== undefined) {
      const { item } = await nextly.updateSingle({
        slug: named.single,
        // The run path hands over the version of one that is there. Of one that isn't, the save
        // makes the first document, and refuses where somebody made it in between.
        data:
          before === undefined ? { ...data, _rev: NEW_DOCUMENT_VERSION } : data,
        ...locale,
      });
      return idOf(item);
    }
    const collection = named.collection ?? "";
    const { item } =
      before === undefined
        ? await nextly.create({ collection, data, ...locale })
        : await nextly.update({
            collection,
            id: named.id ?? "",
            data,
            ...locale,
          });
    return idOf(item);
  } catch (error) {
    // Nothing was written: what was found by the look has changed since, or the save knows more.
    if (!NextlyError.is(error)) throw error;
    if (PUT_RIGHT.has(error.code)) {
      throw refusal(
        byAgent && error.code === "STALE_VERSION"
          ? withoutRevision(error)
          : error
      );
    }
    // What the save alone knows to be wrong with a value, by its place in what was given.
    const { errors } = (error.publicData ??
      {}) as Partial<ValidationPublicData>;
    throw errors === undefined ? error : refusedInput(errors, error);
  }
}

/** The entry as the save will leave it, as the check foresees it. */
const asSaved = ({ before, checked }: Looked): ContentItem => ({
  ...before,
  ...checked.foreseen,
});

/** What a run answers, or a dry run in its place: told from the entry before it and `after` it. */
function answerOf(
  { named, names, locale, before, checked, forGood, goesLiveAt }: Looked,
  after: ContentItem | undefined,
  made: {
    readonly saved: SavedOutput["saved"];
    readonly id?: string;
    readonly rev?: string;
    /** What is still needed of the entry as it was saved; as was foreseen, where that isn't known. */
    readonly needed?: readonly string[];
  }
): SavedOutput {
  const { kind, slug } = names.source;
  const id = made.id ?? named.id ?? (before && idOf(before));
  const rev = made.rev ?? revOf(before);
  return {
    [kind]: slug,
    ...(id === undefined ? {} : { id }),
    ...locale,
    saved: made.saved,
    ...(rev === undefined ? {} : { _rev: rev }),
    ...(goesLiveAt === undefined || made.saved === "nothing"
      ? {}
      : { goesLiveAt }),
    changed: changedFields(names.fields, before ?? {}, after ?? {}),
    missing: [...(made.needed ?? checked.needed ?? [])],
    lost: lostFormatting(checked.texts),
    removed: removedBlocks(checked.texts),
    forGood: forGood.map(({ path }) => placeIn(path)),
    adminPath:
      kind === "single"
        ? `/admin/singles/${slug}`
        : `/admin/collections/${slug}${id === undefined ? "" : `/${encodeURIComponent(id)}`}`,
  };
}

/** What the entry needs as it is stored now, a hook's change among it: the check of no change says. */
async function neededNow(
  nextly: Content,
  named: Named,
  locale: Looked["locale"]
): Promise<readonly string[] | undefined> {
  const now = await nextly.fields.check({
    ...named,
    ...locale,
    data: {},
  } as Parameters<Content["fields"]["check"]>[0]);
  return now.kind === "checked" ? now.needed : undefined;
}

/** Creates or changes an entry, or a Single, as a draft. */
export async function saveContent(
  context: OperationRunContext,
  input: Input,
  asked?: ChangeOfAPlugins
): Promise<SavedOutput> {
  const looked = await look(context, input, asked);
  assertMayReplace(input, looked, context.plan);
  const { nextly, named, names, locale, before, checked } = looked;
  if (!checked.isChanged) {
    return answerOf(looked, before, { saved: "nothing", id: idOf(before) });
  }
  const id = await save(looked, context.byAgent === true);
  const isSingle = names.source.kind === "single";
  const after = await readNow(
    nextly,
    isSingle ? named : { ...named, id },
    locale
  );
  return answerOf(looked, after, {
    saved: "draft",
    id,
    rev: revOf(after),
    needed: await neededNow(
      nextly,
      isSingle ? named : { ...named, id },
      locale
    ),
  });
}
