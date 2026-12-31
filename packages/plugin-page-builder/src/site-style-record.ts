/**
 * Reading and checking a stored Site Style document, with the engine's rules.
 *
 * ## Two postures over ONE set of checks
 *
 * Each section (tokens, fonts, classes, breakpoints) has exactly one checker,
 * and the write path and the read path differ only in what they do with its
 * answer:
 *
 * - **Writes fail closed.** The Site Style single's field validators (in
 *   `site-style-storage`) refuse the whole section on any issue, so garbage
 *   never reaches storage quietly. The checks are the ENGINE's —
 *   `emitTokenBlocks`, `validateFontFace`, `isUsableNamedClass` — because a
 *   validator restated here would drift from the compiler it is guarding.
 * - **Reads tolerate by narrowing.** Stored rows predate their validators, so
 *   a read keeps what it can type and drops what it cannot, exactly as the
 *   engine's own emitters drop what they cannot compile. A read that refused
 *   would take down every page on the site over one legacy row.
 *
 * Isomorphic on purpose: only the engine is imported, so the editor canvas
 * can narrow the serialized defaults it receives with the same checks the
 * server writes by.
 *
 * @module @nextlyhq/plugin-page-builder/site-style-record
 */
import {
  MAX_BREAKPOINT_ID_LENGTH,
  MAX_BREAKPOINTS_PER_AXIS,
  MAX_NAMED_CLASSES,
  TOKEN_KINDS,
  emitTokenBlocks,
  isPlainRecord,
  isDefaultLook,
  isFluidSizes as fluidSizesUsable,
  isLook,
  isTextStyle,
  isUsableNamedClass,
  // The stored order's one rule (colours, the other variables and text
  // styles, each list reading its own), which a design token file's is read
  // by too.
  isColourOrder,
  isTokenPurpose,
  ownLooksRead,
  namedClassesRead,
  newStyleIssueBudget,
  nonTypographyProperties,
  resolveSiteTokens,
  sameSiteToken,
  SITE_TEXT_ROLES,
  siteTextIssues,
  styleIconIssue,
  tokenIdentity,
  tokenLabelIssue,
  usableNamedClasses,
  usableWordStyles,
  validateFontFace,
  validateStyleValues,
  wordStylesIssues,
  type BreakpointDef,
  type BreakpointSet,
  type FontFaceDef,
  type MayFetchUrl,
  type NamedClass,
  type SiteTextEntry,
  type SiteTextMap,
  type SiteTextRole,
  type SiteToken,
  type SiteTokenSet,
  type StyleIssueBudget,
  type TokenKind,
} from "@nextlyhq/blocks-engine";

import { isFluidRange } from "./site-fluid-range";
import {
  BUILT_IN_NAME_FIELDS,
  configuredClassesAt,
  isFormerBuiltInLabel,
  resolveSiteStyle,
  SITE_SETTING_KEYS,
  siteStyleOf,
  withBuiltInNames,
  type SiteSettingKey,
  type SiteStyleData,
} from "./site-style";
import { readStoredJson } from "./stored-json";

/**
 * One section's verdict: the narrowed value a reader may use, and the issues
 * a writer must not ignore.
 *
 * `value` is present whenever the section was SHAPE-readable — even when it
 * carries value-level issues — because the engine already drops a bad token or
 * face at compile time, per entry, and a read that pre-dropped whole sections
 * would lose more than the compiler would. Entries the shape check itself
 * cannot type are excluded from `value` AND reported, so a write refuses them
 * and a read skips them, from the same finding.
 */
export interface SectionCheck<T> {
  value?: T;
  issues: string[];
}

/** An absent section: nothing stored, nothing wrong. */
const EMPTY: SectionCheck<never> = { issues: [] };

/**
 * What a checker needs from the SITE, beyond the value being checked.
 *
 * A predicate rather than the host list it is derived from, so this module
 * keeps importing only the engine and one implementation of host matching
 * answers for every channel — the published sheet, the canvas and this gate.
 */
export interface SectionPolicy {
  /**
   * Which hosts this site will fetch from. Absent means unasked rather than
   * allowed, exactly as the engine treats it: with no policy the scheme
   * allowlist is the only limit on a `url()`.
   */
  mayFetchUrl?: MayFetchUrl;
  /**
   * The CONFIG tier this write will be merged with, when the caller has one.
   *
   * A checker seeing only the stored array judges something no consumer ever
   * compiles. Every consumer reads the merge, config first, and both engine
   * resolutions are first-wins — so a stored class whose slug a config class
   * already holds is accepted here and then dropped at render, and the node
   * referencing it gets no rule at all. Judging the merge is what makes the
   * refusal happen while the writer is present.
   *
   * Absent means the caller stated no defaults, not that there are none to
   * consider; a checker with no config tier judges the stored one, which is
   * exactly what it did before.
   */
  defaults?: SiteStyleData;
}

/** Shared shape guard: a string, when the slot allows one. */
const optionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === "string";

/**
 * A record or nothing, for the two fields whose CONTENTS this layer never reads.
 *
 * Refused rather than narrowed away. Both carry data that exists to survive a
 * round trip — another tool's, and a newer build of this one's — so dropping a
 * malformed one quietly would report a successful save that discarded exactly
 * what the author was trying to keep. The shape is all that can be judged here;
 * what is inside came from a design-token file.
 */
const optionalRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> | undefined =>
  value === undefined || isPlainRecord(value);

/**
 * Whether an entry has the shape of a stored token, before any rule about its
 * values is asked. The type guard is what lets the whitelist below read each
 * field without a cast.
 */
/** A stored token's shape, before any rule about its values is asked. */
interface StoredTokenShape {
  id?: string;
  name: string;
  label?: string;
  /** Judged by the label rule, which refuses one that is no name. */
  group?: unknown;
  /** Judged apart: one this version does not know costs no value. */
  purpose?: unknown;
  kind: string;
  values: { light: string; dark?: string };
  description?: string;
  extensions?: Readonly<Record<string, unknown>>;
  unreadExtension?: Readonly<Record<string, unknown>>;
  fluid?: { small: number; large: number };
}

function isStoredTokenShape(entry: unknown): entry is StoredTokenShape {
  return (
    isPlainRecord(entry) &&
    typeof entry.name === "string" &&
    typeof entry.kind === "string" &&
    (TOKEN_KINDS as readonly string[]).includes(entry.kind) &&
    isPlainRecord(entry.values) &&
    typeof entry.values.light === "string" &&
    optionalString(entry.values.dark) &&
    optionalString(entry.description) &&
    // Shape only. Whether the id can become a custom property is the
    // emitter's question and it already asks it, holding an id to the same
    // grammar as a name because it reaches CSS by the same route. What has
    // to happen HERE is that a non-string is refused rather than skipped:
    // this identity is what a document's `$token` resolves through, so
    // letting an unusable one fall out of the object would lose it on a save
    // the author is told succeeded.
    optionalString(entry.id) &&
    optionalString(entry.label) &&
    optionalRecord(entry.extensions) &&
    optionalRecord(entry.unreadExtension) &&
    (entry.fluid === undefined || isFluidSizes(entry.fluid))
  );
}

/**
 * A fluid size's two sizes as stored: two positive, finite numbers of px.
 * Anything else would make the size again from nonsense when the site's
 * fluid range changes.
 */
function isFluidSizes(
  value: unknown
): value is { small: number; large: number } {
  return (
    isPlainRecord(value) &&
    [value.small, value.large].every(
      size => typeof size === "number" && Number.isFinite(size) && size > 0
    )
  );
}

/**
 * One stored token, read and checked: the token as it is kept, and why a save
 * of it is refused. Display text (a label, a colour's group) is judged here
 * too.
 *
 * Both at once for a purpose this version does not know, as one a newer
 * version stored: a read keeps the value without it, so no page loses a
 * variable over what an editor's list offers it by, and a save is refused,
 * so a mistyped one is never dropped from a write that reports success.
 */
function readStoredToken(
  entry: unknown,
  index: number
): { readonly token?: SiteToken; readonly issue?: string } {
  if (!isStoredTokenShape(entry)) {
    return {
      issue: `tokens[${index}] is not a token: it needs a string name, a kind (${TOKEN_KINDS.join(", ")}), and values with a light string (dark optional). An id, when present, must be a string, extensions must be an object, and a fluid size's two sizes must be positive numbers of px.`,
    };
  }
  const textIssue = displayTextIssue(entry, index);
  if (textIssue !== undefined) return { issue: textIssue };
  const token = storedTokenOf(entry);
  return entry.purpose === undefined || isTokenPurpose(entry.purpose)
    ? { token }
    : {
        token,
        issue: `tokens[${index}] has a purpose that cannot be used: it must be padding, margin, gap, any or width.`,
      };
}

/**
 * Why a token's display text cannot be used: its label, or a colour's group,
 * each judged by the engine's one rule for a label. Refused rather than
 * dropped, because the author is present to fix it and a save that quietly
 * lost the name they typed would report success.
 */
function displayTextIssue(
  entry: StoredTokenShape,
  index: number
): string | undefined {
  const labelIssue = tokenLabelIssue(entry.label);
  if (labelIssue !== undefined) {
    return `tokens[${index}] has a label that cannot be used. ${labelIssue}`;
  }
  const groupIssue = tokenLabelIssue(entry.group);
  return groupIssue === undefined
    ? undefined
    : `tokens[${index}] has a group that cannot be used. ${groupIssue.replace(/^A label/, "A group name")}`;
}

/**
 * The fields a stored token keeps where they are present. This is a
 * WHITELIST: a field it omits is dropped by a save that reports success.
 * The id above all, which is what a rename leaves alone, so a write that
 * lost it would turn every rename into a silent break of every reference;
 * the extensions, so data an import carried survives the next write; and a
 * colour's display group. The guard has already refused any of these that
 * is not of its type, and the label rule any group that is no name.
 */
const KEPT_WHEN_PRESENT = [
  "id",
  "label",
  "group",
  "description",
  "extensions",
  "unreadExtension",
] as const;

/** A checked entry as the token it is kept as. */
function storedTokenOf(entry: StoredTokenShape): SiteToken {
  const kept: Partial<SiteToken> = {};
  for (const key of KEPT_WHEN_PRESENT) {
    const value: unknown = entry[key];
    if (value !== undefined) Object.assign(kept, { [key]: value });
  }
  return {
    ...kept,
    ...(isTokenPurpose(entry.purpose) ? { purpose: entry.purpose } : {}),
    name: entry.name,
    kind: entry.kind as TokenKind,
    values: {
      light: entry.values.light,
      ...(entry.values.dark === undefined ? {} : { dark: entry.values.dark }),
    },
    // The sizes a fluid size was made from: left out, a save would lose them
    // and the size would stop following the site's fluid range.
    ...(entry.fluid === undefined
      ? {}
      : { fluid: { small: entry.fluid.small, large: entry.fluid.large } }),
  };
}

/** One site-wide setting as stored: what is kept of it, and any refusal. */
interface SettingRead {
  readonly kept: Partial<SiteTokenSet>;
  readonly issue?: string;
  /** Several, for a setting with parts of its own, such as the site text. */
  readonly issues?: readonly string[];
}

/** A setting that is absent keeps nothing and is not refused. */
const NOTHING: SettingRead = { kept: {} };

/** Each site-wide setting's reader, in the order they are reported. */
const SETTING_READERS: readonly ((
  raw: Record<string, unknown>
) => SettingRead)[] = [
  ({ prefix }) => {
    if (prefix === undefined) return NOTHING;
    return typeof prefix === "string"
      ? { kept: { prefix } }
      : { kept: {}, issue: "The token prefix must be a string when set." };
  },
  ({ darkMode }) => {
    if (darkMode === undefined) return NOTHING;
    return darkMode === "attribute" || darkMode === "media"
      ? { kept: { darkMode } }
      : {
          kept: {},
          issue: 'darkMode must be "attribute" or "media" when set.',
        };
  },
  ({ fluidRange }) => {
    if (fluidRange === undefined) return NOTHING;
    return isFluidRange(fluidRange)
      ? { kept: { fluidRange: { min: fluidRange.min, max: fluidRange.max } } }
      : {
          kept: {},
          issue:
            "The fluid range must be two positive widths in px, the smallest screen first.",
        };
  },
  ({ order }) => {
    if (order === undefined) return NOTHING;
    return isColourOrder(order)
      ? { kept: { order: [...order] } }
      : {
          kept: {},
          issue:
            "The order must be a list of different code names, each used once.",
        };
  },
  ({ builtInColoursShown }) => {
    if (builtInColoursShown === undefined) return NOTHING;
    return typeof builtInColoursShown === "boolean"
      ? { kept: { builtInColoursShown } }
      : {
          kept: {},
          issue:
            "Whether the built-in colours are shown must be true or false.",
        };
  },
  // Row by row: a refused row is left out and the others are kept.
  ({ siteText }) => {
    const read = storedSiteText(siteText);
    return {
      kept: read.value === undefined ? {} : { siteText: read.value },
      issues: read.issues,
    };
  },
  // Style by style, by the engine's own rule: a refused style is left out
  // and the others are kept, so one bad style never takes the rest off a
  // page; a save is refused on any.
  ({ wordStyles }) => {
    if (wordStyles === undefined) return NOTHING;
    return {
      kept: Array.isArray(wordStyles)
        ? { wordStyles: usableWordStyles(wordStyles) }
        : {},
      issues: wordStylesIssues(wordStyles).map(
        issue => `Word styles: ${issue.message}`
      ),
    };
  },
];

/** The token set's site-wide settings, as stored, and why any is refused. */
function storedSettingsOf(raw: Record<string, unknown>): {
  readonly value: Omit<SiteTokenSet, "tokens">;
  readonly issues: readonly string[];
} {
  const value: Partial<SiteTokenSet> = {};
  const issues: string[] = [];
  for (const read of SETTING_READERS.map(reader => reader(raw))) {
    Object.assign(value, read.kept);
    if (read.issue !== undefined) issues.push(read.issue);
    // One at a time: a reader's report is site data's, of any length, and a
    // spread of a long one overflows the call stack.
    for (const issue of read.issues ?? []) issues.push(issue);
  }
  return { value, issues };
}

/**
 * The stored token set, checked with the engine's own rules.
 *
 * Shape first, because `emitTokenBlocks` walks entries it assumes are
 * records — then the emitter itself, whose issues cover everything about
 * VALUES: names that cannot become custom properties, missing light values,
 * values CSS cannot hold, values that would fetch, colliding properties, and
 * kind mismatches. Refusing on the emitter's whole report is deliberately
 * stricter than the emitter (which writes a kind mismatch and warns): at
 * write time the author is present to fix it, and accepting a value the
 * browser will drop stores a defect for someone else to debug at render time.
 */
export function checkStoredTokens(
  raw: unknown,
  policy: SectionPolicy = {}
): SectionCheck<SiteTokenSet> {
  if (raw === undefined || raw === null) return EMPTY;
  if (!isPlainRecord(raw) || !Array.isArray(raw.tokens)) {
    return {
      issues: ['Tokens must be an object with a "tokens" array.'],
    };
  }
  const issues: string[] = [];
  const tokens: SiteToken[] = [];
  raw.tokens.forEach((entry: unknown, index) => {
    const read = readStoredToken(entry, index);
    if (read.issue !== undefined) issues.push(read.issue);
    if (read.token !== undefined) tokens.push(read.token);
  });

  const settings = storedSettingsOf(raw);
  for (const issue of settings.issues) issues.push(issue);
  const set: SiteTokenSet = { tokens, ...settings.value };
  issues.push(...tokenEmissionIssues(set, policy));
  return { value: set, issues };
}

/**
 * The site's text a stored token set holds: each row the engine's own check
 * (`siteTextIssues`) finds usable, kept as written, and a sentence for each
 * refusal, naming the row. A save is refused on any refusal; a read keeps
 * the usable rows, so one bad row never takes the others off every page.
 */
function storedSiteText(raw: unknown): {
  value: SiteTextMap | undefined;
  issues: string[];
} {
  if (raw === undefined) return { value: undefined, issues: [] };
  const found = siteTextIssues(raw);
  const issues = found.map(issue => `Site text: ${issue.message}`);
  if (!isPlainRecord(raw)) return { value: undefined, issues };
  const refused = new Set(found.map(issue => issue.path.split("/")[1]));
  const kept: Partial<Record<SiteTextRole, SiteTextEntry>> = {};
  for (const role of SITE_TEXT_ROLES) {
    if (!Object.hasOwn(raw, role) || refused.has(role)) continue;
    kept[role] = raw[role] as SiteTextEntry;
  }
  return { value: kept, issues };
}

/**
 * A refused token set with only the refused changes taken back: each
 * variable whose change {@link checkStoredTokens} refuses on its own returns
 * to what was stored (or goes, when it was new), and every other change in
 * the same save stays, to be saved again.
 *
 * Each change is judged by itself on top of what was stored, by the save's
 * own check, so a refusal is pinned on the change that causes it. When no one
 * change is refused alone, as with a removal refused for a use the save
 * counted, nothing here can say which it was, and the set stored before
 * stands, as for any refusal. Nor is anything pinned when what is stored is
 * not known: every variable would read as just added, and a stored one
 * refused alone would be dropped and its removal saved.
 */
export function tokensKeptAfterRefusal(
  refused: SiteTokenSet,
  persisted: SiteTokenSet | null
): SiteTokenSet | null {
  if (persisted === null) return null;
  const before = persisted;
  const stored = new Map(
    before.tokens.map(token => [tokenIdentity(token), token])
  );
  const known = new Set(checkStoredTokens(before).issues);
  const refusedIds = new Set<string>();
  for (const token of refused.tokens) {
    const id = tokenIdentity(token);
    const was = stored.get(id);
    if (was !== undefined && sameSiteToken(was, token)) continue;
    const alone: SiteTokenSet = {
      ...before,
      tokens:
        was === undefined
          ? [...before.tokens, token]
          : before.tokens.map(other => (other === was ? token : other)),
    };
    const issues = checkStoredTokens(alone).issues;
    if (issues.some(issue => !known.has(issue))) refusedIds.add(id);
  }
  if (refusedIds.size === 0) return persisted;
  return {
    ...refused,
    tokens: refused.tokens.flatMap(token => {
      const id = tokenIdentity(token);
      if (!refusedIds.has(id)) return [token];
      const was = stored.get(id);
      return was === undefined ? [] : [was];
    }),
  };
}

/**
 * What emitting this token set would report, minus what the config tier already
 * reported on its own.
 *
 * The emitter is the validator: it is what will read the set on every page
 * render, so its report is the one that counts. The selector is irrelevant to
 * validation; the CSS is discarded.
 *
 * Three runs, because "did this write cause it" and "is this new" are different
 * questions and only the second can be answered by comparing merged against
 * config.
 *
 * The stored set's OWN issues are always reported. A message names the token
 * and not the offending value, so a config token that already emits one and a
 * stored override emitting a different one produce byte-identical strings — and
 * suppressing on that accepts a value the compiler drops. What the writer wrote
 * is theirs whatever the config tier says.
 *
 * Only issues the MERGE creates are compared and suppressed when the config
 * tier already had them, because a collision that predates this write is not
 * reachable from the admin. `resolveSiteStyle` does the merging rather than a
 * second implementation here: it is the one answer to what the merged style is,
 * and a local copy would drift from the render it exists to predict.
 */
function tokenEmissionIssues(
  set: SiteTokenSet,
  policy: SectionPolicy
): string[] {
  // Two runs over the stored set, and the second is not redundant with the
  // first. AS RENDERED is what a page produces. AS AUTHORED is the only view in
  // which two entries sharing one identity are both still present — resolving
  // keys them into a Map and keeps one, so the emitter's collision check cannot
  // observe the pair it names in its own comment. Without this run, an author
  // can rename a token and then create a new one under the freed name, and the
  // save succeeds while one of the two silently stops existing.
  const own = [...new Set([...emittedMessages(set), ...authoredMessages(set)])];
  const merged = resolveSiteStyle(policy.defaults, { tokens: set }).tokens;
  // The config tier emitted under the MERGED prefix, so the two runs are
  // comparable. A collision message renders the custom property the two names
  // both become, and the prefix is part of that rendering rather than part of
  // the collision — emitting the baseline under its own prefix makes a write
  // that changes only the prefix look like a brand new collision, and refuses
  // it for a clash it did not cause and cannot reach.
  const inherited = new Set(
    policy.defaults?.tokens === undefined
      ? []
      : emittedMessages(withPrefixOf(policy.defaults.tokens, merged))
  );
  const reported = new Set(own);
  const issues = [...own];
  for (const message of emittedMessages(merged ?? set)) {
    if (inherited.has(message) || reported.has(message)) continue;
    reported.add(message);
    issues.push(message);
  }
  return issues;
}

/** One token set as it would render under another's prefix. */
function withPrefixOf(
  tokens: SiteTokenSet,
  under: SiteTokenSet | undefined
): SiteTokenSet {
  return under?.prefix === undefined
    ? tokens
    : { ...tokens, prefix: under.prefix };
}

/**
 * What emitting one token set reports, as plain messages, AS RENDERED.
 *
 * Resolved through `resolveSiteTokens` first, because that is what a page does:
 * `PageRenderer` layers the site's tokens over the engine's defaults before
 * compiling, so a stored name that collides with a default is dropped at render
 * while a gate judging the stored and config tiers alone sees nothing at all.
 * Measured: `color-primary` emits no issue on its own and collides with the
 * default `color.primary` on `--site-color-primary` once resolved.
 *
 * Applied here rather than at each call so all three emissions — the stored set,
 * the config baseline and the merge — are judged against the same tier stack.
 */
function emittedMessages(tokens: SiteTokenSet): string[] {
  return emitTokenBlocks(resolveSiteTokens(tokens), ":root").issues.map(
    issue => issue.message
  );
}

/**
 * What emitting one token set reports AS AUTHORED, without resolving it.
 *
 * The un-resolved run exists for one class the resolved one cannot reach.
 * `resolveSiteTokens` is a Map keyed on identity, so two stored entries sharing
 * an identity — a token renamed away from a name, and a new token that claims
 * it — are reduced to one before `emitTokenBlocks` is handed the set. The
 * emitter holds the check for exactly that pair and names it in its own
 * comment; it simply is never shown both.
 *
 * Nothing is restated here. It is the same emitter answering the same question
 * about a set that has not had one of the two removed from it.
 */
function authoredMessages(tokens: SiteTokenSet): string[] {
  return emitTokenBlocks(tokens, ":root").issues.map(issue => issue.message);
}

/** The stored font faces, each checked by the engine's own face validator. */
export function checkStoredFonts(
  raw: unknown
): SectionCheck<readonly FontFaceDef[]> {
  if (raw === undefined || raw === null) return EMPTY;
  if (!Array.isArray(raw)) {
    return { issues: ["Fonts must be an array of font faces."] };
  }
  const issues: string[] = [];
  const faces: FontFaceDef[] = [];
  raw.forEach((entry: unknown, index) => {
    const face = readFontFace(entry);
    if (face === undefined) {
      issues.push(
        `fonts[${index}] is not a font face: it needs a string family and a src array of { url, format? } records.`
      );
      return;
    }
    faces.push(face);
    // The engine decides what a servable face is — including the refusal of
    // remote sources — so its messages travel to the writer verbatim.
    for (const issue of validateFontFace(face, `fonts[${index}]`)) {
      issues.push(issue.message);
    }
  });
  return { value: faces, issues };
}

/**
 * The stored font rows this reader cannot type, named by their position.
 *
 * The reading posture drops what it cannot type, which is right for a RENDER —
 * one legacy row must not take the editor down. It is wrong for a WRITE. A
 * section is saved by replacement, so a writer that appends to the read value
 * sends a list with the dropped rows missing, and they are gone: the write
 * succeeds, because what it sends is exactly what the checker approves.
 *
 * Answered here, from `readFontFace` — the same predicate the reader drops on,
 * so the two cannot come to disagree about which rows survive.
 *
 * A writer that has these must refuse rather than proceed. It is not a
 * regression to refuse: `refusing` in {@link site-style-storage} rejects a
 * write over ANY issue, so the row already blocks every save of this section;
 * refusing early names the row before an upload it cannot use.
 *
 * The same question exists for classes and breakpoints and is not asked here,
 * because their writers hand over a whole set the author edited rather than
 * appending to what was read — a different shape, whose answer belongs with
 * whichever writer first needs it.
 *
 * @param doc - The stored Site Style document, as read
 * @returns One `fonts[i]` label per unreadable row, empty when all were typed
 */
export function unreadableStoredFonts(doc: unknown): readonly string[] {
  if (!isPlainRecord(doc) || !Array.isArray(doc.fonts)) return [];
  const unreadable: string[] = [];
  doc.fonts.forEach((entry: unknown, index) => {
    if (readFontFace(entry) === undefined) unreadable.push(`fonts[${index}]`);
  });
  return unreadable;
}

/** One face's shape, or nothing. Value rules stay `validateFontFace`'s. */
function readFontFace(entry: unknown): FontFaceDef | undefined {
  if (!isPlainRecord(entry) || typeof entry.family !== "string") {
    return undefined;
  }
  const src = readFontSources(entry.src);
  const source = readFontOrigin(entry.source);
  if (src === undefined || source === null || !descriptorsAreWords(entry)) {
    return undefined;
  }
  return {
    family: entry.family,
    src,
    ...optionalField("weight", entry.weight),
    ...optionalField("style", entry.style),
    ...optionalField("display", entry.display),
    ...optionalField("unicodeRange", entry.unicodeRange),
    // Kept, so a writer appending to what it read stores it back unchanged.
    ...(source === undefined ? {} : { source }),
  };
}

/** A face's files as `{ url, format? }` records, or nothing when one is not. */
function readFontSources(raw: unknown): FontFaceDef["src"] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const src: FontFaceDef["src"][number][] = [];
  for (const source of raw) {
    const record: unknown = source;
    if (
      !isPlainRecord(record) ||
      typeof record.url !== "string" ||
      !optionalString(record.format)
    ) {
      return undefined;
    }
    src.push({ url: record.url, ...optionalField("format", record.format) });
  }
  return src;
}

/** Whether a face's descriptors are each absent or a string. */
function descriptorsAreWords(entry: Record<string, unknown>): boolean {
  return [entry.weight, entry.style, entry.display, entry.unicodeRange].every(
    optionalString
  );
}

/** `{ [key]: value }` when the value is there, and nothing when it is not. */
function optionalField<K extends string>(
  key: K,
  value: unknown
): Partial<Record<K, string>> {
  const field: Partial<Record<K, string>> = {};
  if (typeof value === "string") field[key] = value;
  return field;
}

/**
 * Where a face came from, read for its shape: `undefined` when it says
 * nothing, `null` when it is not one of the two kinds with words beside it.
 * How long those words may be stays `validateFontFace`'s.
 */
function readFontOrigin(
  raw: unknown
): NonNullable<FontFaceDef["source"]> | undefined | null {
  if (raw === undefined) return undefined;
  if (
    !isPlainRecord(raw) ||
    (raw.kind !== "google" && raw.kind !== "upload") ||
    !optionalString(raw.id) ||
    !optionalString(raw.licence) ||
    !optionalString(raw.category) ||
    !optionalString(raw.subset)
  ) {
    return null;
  }
  return {
    kind: raw.kind,
    ...(raw.id === undefined ? {} : { id: raw.id }),
    ...(raw.licence === undefined ? {} : { licence: raw.licence }),
    ...(raw.category === undefined ? {} : { category: raw.category }),
    ...(raw.subset === undefined ? {} : { subset: raw.subset }),
  };
}

/**
 * Every property map inside a class envelope, with the address it sits at.
 *
 * `NodeStyles` is state × breakpoint × property, and the engine's value
 * validator judges ONE state × breakpoint's properties, so the two levels above
 * it are flattened here, by OWN key as the engine reads style maps.
 *
 * Every key is descended rather than only the states and breakpoints this
 * package knows. A breakpoint the site has not defined compiles to no rule
 * today and to a real rule the moment someone defines it, so a walk that
 * visited only what compiles now would gate less than the sheet eventually
 * serves. A level that is not a record is skipped rather than reported: the
 * envelope's SHAPE is `isUsableNamedClass`'s question, already asked.
 *
 * A generator, so a caller that has seen enough stops the walk rather than
 * receiving a list that was built in full first. The number of maps is bounded
 * only by the document's byte cap, and a payload can spend that cap on maps as
 * easily as on values.
 */
function* styleMapsIn(
  styles: Readonly<Record<string, unknown>>
): Generator<{ at: string; values: Readonly<Record<string, unknown>> }> {
  // `for...in` with an own-key guard rather than `Object.keys`, which is the
  // idiom `validateStyleValues` iterates its own property map by, for the
  // reason its comment gives: a map with a hundred thousand keys would
  // otherwise be materialised in full before anything downstream can stop.
  // Measured through a proxy counting descriptor lookups, breaking after the
  // first entry: `Object.keys` costs one per key up front, `for...in` one in
  // total. The guard is what keeps this to OWN keys, which the engine reads
  // style maps by.
  for (const state in styles) {
    if (!Object.hasOwn(styles, state)) continue;
    const byBreakpoint = styles[state];
    if (!isPlainRecord(byBreakpoint)) continue;
    for (const breakpoint in byBreakpoint) {
      if (!Object.hasOwn(byBreakpoint, breakpoint)) continue;
      const values = byBreakpoint[breakpoint];
      if (isPlainRecord(values)) yield { at: `${state}.${breakpoint}`, values };
    }
  }
}

/**
 * The values inside one class, judged by the engine's own validator.
 *
 * `isUsableNamedClass` types the envelope and stops at it: it never reads
 * inside `styles`. So the section's only value-level limit used to be whatever
 * the compiler drops at render, which is too late for a `url()` — the sheet is
 * already serving it to every visitor of every page. The token section has
 * never had that gap, because its gate IS its emitter.
 *
 * Errors only. A warning is a value the engine ACCEPTS and emits, so refusing
 * on one would refuse writes whose result the sheet would render happily.
 *
 * The MODE follows the policy, and it decides exactly one thing: whether a
 * property this engine has not learned is an error or a warning. Measured —
 * `mode === "strict" ? "error" : "warning"` occurs once in the whole validator,
 * in the unknown-property branch — so this switch cannot over-refuse anything
 * else.
 *
 * With no policy the answer is FORGIVING: a document written by a newer engine
 * is not something the author can fix here, and there is no host rule to
 * enforce anyway.
 *
 * With a policy it is STRICT, because the validator does not look INSIDE an
 * unknown property. `{ futureBackground: { url: "https://tracker.example" } }`
 * yields `unknown-style-property` alone — no value check at all — so a
 * forgiving read would store a URL that becomes live the moment an engine
 * learns that property, with no further validating write. A gate that cannot
 * judge a value must not pass it: this package's own url-policy module states
 * the same rule for the same reason, that a security control should fail
 * toward the annoyance. The cost is that a site WITH a host policy cannot store
 * a property this engine does not know, and is told which one.
 *
 * The BUDGET is the caller's, spanning the whole section, and the walk stops
 * when it is spent. One budget per MAP would bound each map and nothing else:
 * measured, a class spreading bad properties over 200 maps produced 40,200
 * diagnostics that way against 201 with one budget, and the map count is
 * limited only by the document's byte cap. Per CLASS has the same shape one
 * level up — `MAX_NAMED_CLASSES` is 2000, and the count check reports without
 * stopping the walk, so the array is not bounded at all.
 */
function classValueIssues(
  entry: NamedClass,
  index: number,
  policy: SectionPolicy,
  budget: StyleIssueBudget
): string[] {
  const options =
    policy.mayFetchUrl === undefined
      ? undefined
      : { mayFetchUrl: policy.mayFetchUrl };
  const mode = policy.mayFetchUrl === undefined ? "forgiving" : "strict";
  const issues: string[] = [];
  for (const { at, values } of styleMapsIn(entry.styles)) {
    for (const issue of validateStyleValues(
      values,
      `classes[${index}].styles.${at}`,
      mode,
      budget,
      false,
      undefined,
      options
    )) {
      if (issue.severity === "error") issues.push(issue.message);
    }
    // Truncation is itself an error, so it is already among the messages above
    // and the write is refused. What stopping adds is that the refusal costs a
    // bounded amount of work rather than one batch per remaining map.
    if (budget.truncated) break;
  }
  return issues;
}

/**
 * What the stored classes do once merged with the tier they will be merged with.
 *
 * Asked of `resolveSiteStyle` rather than modelled here, and asked even when
 * there is no config tier: the merge of nothing and the stored array is the
 * stored array, so one path covers both and the cap cannot be lost with it.
 *
 * The merge is keyed by class ID, so a stored class sharing an id with a config
 * one REPLACES it — concatenating the two tiers instead would refuse a
 * deliberate override as a duplicate, and would count a replacement twice
 * against the cap.
 *
 * What survives the merge and still breaks is a SLUG held by two different
 * ids: the compiler drops the later one, so a node referencing it gets no rule.
 * The cap is the merged length for the same reason — the compiler truncates the
 * merged library by array prefix.
 */
function mergedLibraryIssues(
  classes: readonly NamedClass[],
  policy: SectionPolicy
): string[] {
  // Asked of the engine, never modelled. `usableNamedClasses` is the list the
  // compiler writes and the renderer is handed, so it already applies the
  // ordering (`orderIndex`, then `id`) and the claim rules (a slug or an id
  // already taken drops the later entry). Reproducing those here was wrong four
  // separate ways, each a different rule; asking cannot be wrong in any of
  // them.
  //
  // The cap is applied BEFORE resolution, as an array prefix on the whole
  // library, so it is applied that way here too.
  const merged = resolveSiteStyle(policy.defaults, { classes }).classes ?? [];
  const before = referableClassIds(policy.defaults?.classes ?? []);
  const after = referableClassIds(merged);
  const shadowed = looksShadowed(merged, after);
  // A block's own look is never a class a page refers to: it takes effect when
  // it is the one own look of its type the engine reads as that type's base.
  const ownRead = new Set(ownLooksRead(merged).map(entry => entry.id));

  const issues: string[] = [];
  // A class the site used to render and no longer does. This write caused it,
  // whether by claiming its slug, taking its id, reordering it behind another,
  // or pushing it past the cap. A look the site's own style shadows is not
  // one: the style keeps its name by design, so the site keeps it saved.
  for (const id of before) {
    if (!after.has(id) && !shadowed.has(id)) {
      issues.push(
        `Saving this would stop the class "${id}" rendering: once merged with this site's config it is no longer one of the ${MAX_NAMED_CLASSES} the compiler reads, or another class claims its slug or id first.`
      );
    }
  }
  // A class in this write that will not render. Reported by id, because that is
  // what a node references and what the author can act on.
  for (const entry of classes) {
    if (!after.has(entry.id) && !ownRead.has(entry.id)) {
      issues.push(
        `The class "${entry.id}" would not render: once merged with this site's config another class claims its slug or id first, or it falls past the ${MAX_NAMED_CLASSES} the compiler reads.`
      );
    }
  }
  return issues;
}

/**
 * The looks a rendered shared style shadows: those left out because a style
 * holds their name, which the compiler gives the style first so seeding a
 * look never takes a name a site already uses. Derived from what renders,
 * so a look left out for any other reason is not among them.
 */
function looksShadowed(
  merged: readonly NamedClass[],
  rendered: ReadonlySet<string>
): ReadonlySet<string> {
  const styleSlugs = new Set(
    merged
      .filter(entry => rendered.has(entry.id) && !isLook(entry))
      .map(entry => entry.slug)
  );
  return new Set(
    merged
      .filter(
        entry =>
          isLook(entry) && !rendered.has(entry.id) && styleSlugs.has(entry.slug)
      )
      .map(entry => entry.id)
  );
}

/**
 * The ids a library actually renders, as the compiler resolves it: the part
 * the compiler reads (its capped prefix), then the ordering and claim rules.
 * These are also the classes a page may add a reference to.
 */
export function referableClassIds(
  library: readonly NamedClass[]
): ReadonlySet<string> {
  return new Set(
    usableNamedClasses(namedClassesRead(library)).map(entry => entry.id)
  );
}

/**
 * A class entry with its shared-style marks checked: the name an author gave
 * it and its lock. Each mark that cannot be used adds an issue, which refuses
 * a write, and is left out of the entry a read keeps.
 */
function withUsableMarks(
  entry: NamedClass,
  index: number,
  issues: string[]
): NamedClass {
  // Read as unknown: the type states what a usable entry holds, while a
  // stored one may hold anything under these keys.
  const record: { readonly label?: unknown; readonly locked?: unknown } = entry;
  // The name is display text, judged by the engine's one rule for a label, so
  // a shared style's name and a variable's are held to the same line.
  const labelIssue = tokenLabelIssue(record.label);
  // Present or absent, never `false`: one spelling for "unlocked", so a lock
  // comparison cannot read `false` and absent as a change.
  const lockUsable = record.locked === undefined || record.locked === true;
  if (labelIssue !== undefined) {
    issues.push(
      `classes[${index}] has a name that cannot be used. ${labelIssue}`
    );
  }
  if (!lockUsable) {
    issues.push(
      `classes[${index}] has a lock that cannot be read: it is true while the class is locked, and absent otherwise.`
    );
  }
  if (labelIssue === undefined && lockUsable) return entry;
  // A read keeps the class and drops only the mark it cannot use; the write
  // was refused by the issues above.
  const { label, locked, ...rest } = entry;
  return {
    ...rest,
    ...(labelIssue === undefined && label !== undefined ? { label } : {}),
    ...(lockUsable && locked !== undefined ? { locked } : {}),
  };
}

/** The most devices a site has: every breakpoint on both axes. */
const MAX_FLUID_DEVICES = 2 * MAX_BREAKPOINTS_PER_AXIS;

/**
 * Whether a text style's fluid sizes can be kept: a record of devices, at most
 * one per device a site can have, each holding two sizes by the engine's one
 * rule (`isFluidSizes`, the bound "Fluid…" itself applies), on a text
 * style only. Bounded before it is walked, as stored data reaches here.
 */
function usableFluidSizes(entry: NamedClass): boolean {
  const sizes: unknown = (entry as { readonly fluidSizes?: unknown })
    .fluidSizes;
  if (!isPlainRecord(sizes) || !isTextStyle(entry)) return false;
  let devices = 0;
  for (const device in sizes) {
    if (!Object.hasOwn(sizes, device)) continue;
    devices += 1;
    if (devices > MAX_FLUID_DEVICES) return false;
    if (device === "" || device.length > MAX_BREAKPOINT_ID_LENGTH) return false;
    if (!fluidSizesUsable(sizes[device])) return false;
  }
  return true;
}

/**
 * A class entry with its fluid sizes checked. Absent, the entry comes back as
 * it is. Sizes that cannot be used add an issue, which refuses a write, and
 * are left out of the entry a read keeps: a range change would otherwise make
 * a size again from nonsense.
 */
function withUsableFluidSizes(
  entry: NamedClass,
  index: number,
  issues: string[]
): NamedClass {
  if (entry.fluidSizes === undefined || usableFluidSizes(entry)) return entry;
  issues.push(
    `classes[${index}] has fluid sizes that cannot be used: each device's two sizes must be numbers of px above zero, on a text style.`
  );
  const { fluidSizes: _unusable, ...rest } = entry;
  return rest;
}

/**
 * A class entry with its icon checked by the engine's one rule
 * (`styleIconIssue`): an icon id and its place, on a block style. One that
 * cannot be used adds an issue, which refuses a write, and is left out, with
 * its place, of the entry a read keeps.
 */
function withUsableIcon(
  entry: NamedClass,
  index: number,
  issues: string[]
): NamedClass {
  const issue = styleIconIssue(entry);
  if (issue === undefined) return entry;
  issues.push(`classes[${index}] ${issue}`);
  const { icon: _icon, iconPlace: _place, ...rest } = entry;
  return rest;
}

/**
 * The stored class library.
 *
 * Usability per entry is the engine's `isUsableNamedClass` — the same
 * predicate the compiler and the renderer consult, so a class stored here is
 * a class they will read. `orderIndex` is checked on top because the
 * predicate does not cover it, yet the type requires it and the library
 * order is what precedence between classes MEANS.
 *
 * Duplicates are refused at write where the compiler would drop them at read:
 * a duplicate slug puts two rule sets on one selector, and a duplicate id
 * makes a node's reference ambiguous. Both are cheaper to reject while the
 * writer is present than to explain after a page styles itself with the
 * wrong preset.
 *
 * The VALUES inside each entry are judged too, under the site's host policy —
 * see `classValueIssues`. A class is emitted into the sheet of every public
 * page, so a `url()` here reaches every visitor, and it is emitted verbatim
 * rather than through the `var()` substitution that makes a token's own gate
 * the last chance to stop one.
 */
/**
 * Why a stored class's role makes it unusable, in words an author can act on,
 * or `undefined` when its role is fine. Asked before the general usability
 * check, whose single sentence about ids, slugs and indexes would not tell an
 * author that a text style may hold only typography, or which property broke
 * that.
 *
 * The rule itself is the engine's (`isUsableNamedClass` refuses the same
 * entries), so a class refused here is one the stylesheet would leave out.
 */
function roleIssue(entry: unknown, index: number): string | undefined {
  if (!isPlainRecord(entry) || entry.role === undefined) return undefined;
  const at = `classes[${index}]`;
  if (entry.role !== "text") {
    // Named only when it is text an author could have typed; any other value
    // is described rather than stringified.
    const named =
      typeof entry.role === "string"
        ? `the role "${entry.role.slice(0, 40)}"`
        : "a role that is not text";
    return `${at} has ${named}; the only role a class may have is "text", for a text style.`;
  }
  if (entry.blockType !== undefined) {
    return `${at} is a text style, which no block type owns: any block may wear one.`;
  }
  // Five named at most, so a stored entry with thousands of bad keys costs
  // five reads past the first, not one per key.
  const others = nonTypographyProperties(entry.styles, 5);
  if (others.length === 0) return undefined;
  const named = others.map(property => `"${property}"`);
  const list =
    named.length === 1
      ? named[0]
      : `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
  return `${at} is a text style, which holds typography only: ${list} ${named.length === 1 ? "is" : "are"} not typography.`;
}

export function checkStoredClasses(
  raw: unknown,
  policy: SectionPolicy = {}
): SectionCheck<readonly NamedClass[]> {
  if (raw === undefined || raw === null) return EMPTY;
  if (!Array.isArray(raw)) {
    return { issues: ["Classes must be an array of named classes."] };
  }
  const issues: string[] = [];

  // ONE for the whole section: see `classValueIssues` for why neither per map
  // nor per class bounds the work a single write can ask for.
  const budget = newStyleIssueBudget();
  const classes: NamedClass[] = [];
  const ids = new Set<string>();
  const slugs = new Set<string>();
  raw.forEach((entry: unknown, index) => {
    const role = roleIssue(entry, index);
    if (role !== undefined) {
      issues.push(role);
      return;
    }
    if (!isUsableNamedClass(entry) || !Number.isFinite(entry.orderIndex)) {
      issues.push(
        `classes[${index}] is not a usable class: it needs a string id, a lowercase dash-separated slug, a numeric orderIndex and a styles record.`
      );
      return;
    }
    if (ids.has(entry.id)) {
      issues.push(`classes[${index}] repeats the id "${entry.id}".`);
      return;
    }
    // Judged as it merges: an override of a built-in that leaves out its
    // name fields takes the code's, so its own-style mark is the code's too.
    const named =
      withBuiltInNames(policy.defaults?.classes, [entry])?.[0] ?? entry;
    // A block's own look is never written as a class and claims no slug, as
    // the engine's claim rules have it, so a style may share its name.
    const claimsSlug = !isDefaultLook(named);
    if (claimsSlug && slugs.has(entry.slug)) {
      issues.push(`classes[${index}] repeats the slug "${entry.slug}".`);
      return;
    }
    ids.add(entry.id);
    if (claimsSlug) slugs.add(entry.slug);
    // Reported but still returned, as this module's two postures require: a
    // write refuses the section on any issue, while a read keeps the entry the
    // compiler will narrow for itself.
    if (!budget.truncated) {
      issues.push(...classValueIssues(entry, index, policy, budget));
    }
    issues.push(...blockStyleMarkIssues(named, index));
    issues.push(...builtInRenameIssues(entry, index, policy));
    classes.push(
      withUsableIcon(
        withUsableFluidSizes(
          withUsableMarks(entry, index, issues),
          index,
          issues
        ),
        index,
        issues
      )
    );
  });
  issues.push(...mergedLibraryIssues(classes, policy));
  issues.push(...secondStarIssues(classes, policy));
  return { value: classes, issues };
}

/**
 * The block style marks an entry carries that can't be used: the default ★,
 * `true` only on a style blocks of its type can pick (never a block's own
 * style, which is the default already, nor a shared style), and `hidden`,
 * `true` only on a block style. Each adds an issue, which refuses a write.
 */
function blockStyleMarkIssues(entry: NamedClass, index: number): string[] {
  // Read as unknown: a stored entry may hold anything under these keys.
  const record: { readonly starred?: unknown; readonly hidden?: unknown } =
    entry;
  const issues: string[] = [];
  const pickable = isLook(entry) && !isDefaultLook(entry);
  if (record.starred !== undefined && (record.starred !== true || !pickable)) {
    issues.push(
      `classes[${index}] has a default ★ mark that cannot be used: it is true on a block style a block can pick, and absent otherwise.`
    );
  }
  if (
    record.hidden !== undefined &&
    (record.hidden !== true || !isLook(entry))
  ) {
    issues.push(
      `classes[${index}] has a hidden mark that cannot be used: it is true on a hidden block style, and absent otherwise.`
    );
  }
  return issues;
}

/**
 * A stored override of a built-in block style (one a block or a plugin
 * supplies in code) that renames it: its name, its slug, its block type and
 * whether it is the block's own style stay as the code states them, so a
 * block style is only ever renamed where its name is written.
 *
 * The name alone may be left out, as an edit of a built-in's styles and an
 * export taken back into a site with the same built-ins store it: it only
 * names the style, and the merge gives it the code's. The slug, the block
 * type and the own-style mark decide what the entry IS (whether it claims
 * a slug, whether it may carry ★), and every reader of the stored row reads
 * them, many without the code's defaults; so they are stated, as the code
 * states them.
 */
function builtInRenameIssues(
  entry: NamedClass,
  index: number,
  policy: SectionPolicy
): string[] {
  const code = policy.defaults?.classes?.find(each => each.id === entry.id);
  if (code === undefined || !isLook(code)) return [];
  const same = BUILT_IN_NAME_FIELDS.every(
    field =>
      entry[field] === code[field] ||
      // Left out, or the name the code gave it before: no rename either way.
      (field === "label" &&
        (entry.label === undefined ||
          isFormerBuiltInLabel(entry.id, entry.label)))
  );
  return same
    ? []
    : [
        `classes[${index}] is a built-in block style, "${code.label ?? code.slug}", so it can't be renamed.`,
      ];
}

/**
 * The block type `entry` is the default ★ of, as the Single counts the mark:
 * a block style marked `starred: true`; none for any other class. The one
 * reading the Single's own check (`secondStarIssues`) and the page's Publish,
 * which sends the change taking ★ from the live default with a style taking
 * it over, both make, so the publish never sends what the check refuses.
 */
export function starredBlockType(entry: NamedClass): string | undefined {
  // `isLook` has read `blockType` as a block type's name.
  return entry.starred === true && isLook(entry) ? entry.blockType : undefined;
}

/**
 * Each block type holding more than one default ★ once the stored classes
 * are merged with the config tier: one style per type carries it.
 */
function secondStarIssues(
  classes: readonly NamedClass[],
  policy: SectionPolicy
): string[] {
  const merged = resolveSiteStyle(policy.defaults, { classes }).classes ?? [];
  const counts = new Map<string, number>();
  for (const entry of merged) {
    // Read by `starredBlockType`, as the page's Publish reads the mark.
    const type = starredBlockType(entry);
    if (type === undefined) continue;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, count]) => count > 1)
    .map(
      ([type, count]) =>
        `Only one block style per block type can be the default ★: "${type}" has ${count}.`
    );
}

/**
 * The stored breakpoint set.
 *
 * The rules are the ones the engine's validation states about the set it is
 * handed: ids unique ACROSS both axes (a node's style key carries no axis, so
 * a repeated id is ambiguous), at most `MAX_BREAKPOINTS_PER_AXIS` per axis,
 * and a `maxWidth` that is a positive number when present. An absent axis
 * reads as empty rather than refusing, so a document storing only viewport
 * breakpoints — the common case — round-trips unchanged.
 */
export function checkStoredBreakpoints(
  raw: unknown
): SectionCheck<BreakpointSet> {
  if (raw === undefined || raw === null) return EMPTY;
  if (!isPlainRecord(raw)) {
    return {
      issues: ["Breakpoints must be an object with viewport/container arrays."],
    };
  }
  const issues: string[] = [];
  const seen = new Set<string>();
  const readAxis = (axis: "viewport" | "container"): BreakpointDef[] => {
    const rawAxis = raw[axis];
    if (rawAxis === undefined) return [];
    if (!Array.isArray(rawAxis)) {
      issues.push(`breakpoints.${axis} must be an array.`);
      return [];
    }
    if (rawAxis.length > MAX_BREAKPOINTS_PER_AXIS) {
      issues.push(
        `breakpoints.${axis} defines ${rawAxis.length} breakpoints; the maximum per axis is ${MAX_BREAKPOINTS_PER_AXIS}.`
      );
    }
    const defs: BreakpointDef[] = [];
    rawAxis.forEach((entry: unknown, index) => {
      if (
        !isPlainRecord(entry) ||
        typeof entry.id !== "string" ||
        entry.id === "" ||
        typeof entry.label !== "string" ||
        (entry.maxWidth !== undefined &&
          (typeof entry.maxWidth !== "number" ||
            !Number.isFinite(entry.maxWidth) ||
            entry.maxWidth <= 0))
      ) {
        issues.push(
          `breakpoints.${axis}[${index}] is not a breakpoint: it needs a string id, a label, and a positive maxWidth when one is set.`
        );
        return;
      }
      if (seen.has(entry.id)) {
        issues.push(
          `breakpoints.${axis}[${index}] repeats the id "${entry.id}"; ids must be unique across both axes.`
        );
        return;
      }
      seen.add(entry.id);
      defs.push({
        id: entry.id,
        label: entry.label,
        ...(entry.maxWidth === undefined ? {} : { maxWidth: entry.maxWidth }),
      });
    });
    return defs;
  };
  const viewport = readAxis("viewport");
  const container = readAxis("container");
  return { value: { viewport, container }, issues };
}

/**
 * The config's classes as the site draws them, over a stored or sent tokens
 * section: the one merge's derivation (`configuredClassesAt`) across the range
 * that section stores, else the code's own.
 *
 * For the writes that compare with the code's classes outside the merge: a
 * breakpoint removal's strip, its undo's restore, and the lock guard that
 * accepts both. They meet the code's styles as the site draws them, or an
 * override they store would keep the clamp the code made across its own range
 * and stop following the site's. Read as stored data: SQLite hands the
 * section back as text, and an unreadable one leaves the code's range.
 */
export function configuredClassesOver(
  defaults: SiteStyleData | undefined,
  tokens: unknown
): readonly NamedClass[] {
  return (
    configuredClassesAt(
      defaults,
      checkStoredTokens(readStoredJson(tokens)).value
    ) ?? []
  );
}

/**
 * The stored tier of the site style, read from a Site Style document.
 *
 * Reading posture: keep what the checkers could type, drop what they could
 * not, and say nothing — the engine reports and skips value-level problems at
 * compile, so re-reporting them per render would say the same thing twice.
 *
 * Also how the editor reads the code tier the admin's `clientConfig` sends,
 * so the settings it locks are kept: only the known ones. A stored record
 * holds none, and its own would lock nothing: only the code tier's are read.
 */
export function readSiteStyleRecord(doc: unknown): SiteStyleData {
  if (!isPlainRecord(doc)) return {};
  return siteStyleOf({
    tokens: checkStoredTokens(doc.tokens).value,
    fonts: checkStoredFonts(doc.fonts).value,
    classes: checkStoredClasses(doc.classes).value,
    breakpoints: checkStoredBreakpoints(doc.breakpoints).value,
    ...lockedIn(doc.locked),
  });
}

/** The known settings a `locked` list names, or nothing. */
function lockedIn(raw: unknown): Pick<SiteStyleData, "locked"> {
  if (!Array.isArray(raw)) return {};
  const known = new Set<string>(SITE_SETTING_KEYS);
  const locked = raw.filter(
    (key): key is SiteSettingKey => typeof key === "string" && known.has(key)
  );
  return locked.length === 0 ? {} : { locked };
}
