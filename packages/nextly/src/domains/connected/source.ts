/**
 * What is connected to a site, as the list "Connected apps and devices"
 * reads it: rows that come from sources, one source for each kind of
 * connection the site keeps. The command line's sign-ins are one, the API
 * keys made for agents another.
 *
 * A source answers which connections stand and ends the ones it is told to.
 * It never decides who may see or end what: core has judged that before it
 * asks, and the source is told "this person's" or "everybody's". What it
 * answers is checked before anyone sees it (`./asked`).
 *
 * @module domains/connected/source
 * @experimental
 */

/**
 * What a connection may do: all its person may (`person`), what the site
 * lets agents do (`site`), what one role may (`role`), read alone (`read`),
 * or read and write drafts (`draft`).
 */
export const CONNECTION_LEVELS = [
  "person",
  "site",
  "role",
  "read",
  "draft",
] as const;

export interface ConnectionMay {
  level: (typeof CONNECTION_LEVELS)[number];
  /** The role's name, at the level `role`. */
  role?: string;
  /** The collections it is limited to, by slug; null for no such limit. */
  collections: string[] | null;
}

/** One connection as its source answers it. Times are ISO 8601. */
export interface SourceRow {
  /**
   * What the source ends it by, never a secret: letters, digits and
   * `. _ : ~ -`, at most 191 of them, so it stands in an address as it is.
   */
  id: string;
  /** One of the source's own `kinds`. */
  kind: string;
  /** The id of the person it acts for. */
  person: string;
  /** Its name, as the app, the computer or the person gave it. */
  name: string;
  /** Where it comes from, such as an app's host; null when nothing says. */
  address: string | null;
  may: ConnectionMay;
  madeAt: string;
  /** When it was last used; null when it never was, or when no use is kept. */
  lastUsedAt: string | null;
  endsAt: string | null;
  /** What works through it and ends with it. */
  through?: Omit<SourceRow, "through">[];
}

/** One connection that stands: enough to count it and to end it. */
export type StandingRow = Pick<SourceRow, "id" | "person" | "kind">;

/** What every ask carries. */
interface Ask {
  /**
   * Aborted once core stops waiting for the answer, so the work behind it can
   * stop too.
   */
  signal: AbortSignal;
}

/** Whose connections an ask is about: one person's, or everybody's (null). */
interface AskAbout extends Ask {
  person: string | null;
}

/** How long a source's words may be, in characters. */
export const SOURCE_WORDS_MAX = { title: 80, about: 200, kind: 80 } as const;

/** One kind of connection the site keeps, as core asks for it. */
export interface ConnectionSource {
  /** Its name, unique on the site: `core:sign-ins`. */
  name: string;
  /** What its part of the list is called. */
  title: string;
  /** One line under the title that says what these connections are. */
  about?: string;
  /** Each kind of connection it holds, in the words a sentence counts it by. */
  kinds: Readonly<Record<string, { one: string; many: string }>>;
  /** One page of the connections that stand, newest first, and how many do. */
  list(
    ask: AskAbout & { page: number; limit: number }
  ): Promise<{ rows: SourceRow[]; total: number }>;
  /**
   * The connections that stand, those working through another included, at
   * most `limit` of them, newest first, and how many there are. With `ids`,
   * only those of them that stand.
   */
  standing(
    ask: AskAbout & { ids?: readonly string[]; limit: number }
  ): Promise<{ rows: StandingRow[]; total: number }>;
  /**
   * End these connections, for the person `by`, and answer the ids this call
   * ended. An id that no longer stands is left out rather than refused.
   */
  end(
    ask: Ask & { ids: readonly string[]; by: { userId: string } }
  ): Promise<{ ended: string[] }>;
}

/** A source with what this caller may do with it, decided by core. */
export interface AskedSource extends ConnectionSource {
  /** Whether the caller may end this source's connections at all. */
  mayEnd: boolean;
  /**
   * Records what was ended, for a source whose own ends leave no record. Never
   * fails an end that is made already.
   */
  record?: (ended: readonly StandingRow[]) => Promise<void>;
}
