/**
 * The words of "Connected apps and devices", kept together so the page and
 * its tests read one copy.
 * Each is an export of its own, read as `CONNECTED_WORDS.name`: a name on an object would be
 * shipped with every sentence, and again wherever one is used.
 *
 * @module components/features/connected/connected-words
 */
import type {
  Connection,
  ConnectionCount,
  ConnectionsEnding,
  ConnectionSource,
} from "@admin/services/connectedApi";

export const SIGN_INS = "core:sign-ins";
export const AGENT_KEYS = "core:agent-keys";

export const title = "Connected apps and devices";
export const atOnce = "Revoking takes effect at once.";
export const whileOff =
  "AI access is Off. These stay signed in but can't reach the site until it's on again.";
export const revoke = "Revoke";
export const revokeAll = "Revoke all";
export const revokeAllMine = "Revoke all mine";
export const computers = "Signed in from a computer";
export const noneOfMine = [
  "None yet. Yours appear here once you run",
  ".",
] as const;
export const noneOfAnyone = [
  "None yet. They appear here once someone runs",
  "against this site.",
] as const;
export const none = "None yet.";
export const local = [
  "Agents working on a copy on your own computer (",
  ") aren't listed.",
] as const;
export const loading = "Loading…";
export const failed = "This part can't be loaded now.";
export const allFailed = "Connected apps and devices could not be loaded.";
export const retry = "Try again";
export const more = "Show more";
export const loadingMore = "Loading more…";
export const through = "Working through this sign-in";
export const unused = "Not used yet";
export const noAddress = "No address given";
export const noCollections = "No collections";
export const revoking = "Revoking…";
export const counting = "Counting what is connected…";
export const nothing = "Nothing is connected now.";
export const nothingToRevoke = "Nothing can be revoked now.";
export const askAllTitle = "Revoke everything on this site?";
export const askMineTitle = "Revoke everything of yours?";
export const notRevoked = "Not revoked.";
export const scopeChanged =
  "What you may see here has changed. Look at the list, then ask again.";

/** Which of core's own kinds a connection is, or null for a plugin's. */
type CoreKind = "sign-in" | "agent-pass" | "agent-key" | null;

/**
 * Judged by its source first: a plugin names its kinds as it likes, `sign-in`
 * among them, and core's words are true of core's own alone.
 */
function coreKindOf({
  source,
  kind,
}: Pick<Connection, "source" | "kind">): CoreKind {
  if (source === AGENT_KEYS) return "agent-key";
  if (source !== SIGN_INS) return null;
  return kind === "agent-pass" ? "agent-pass" : "sign-in";
}

const UNNAMED = {
  "sign-in": "Unnamed computer",
  "agent-pass": "Unnamed agent",
  "agent-key": "Unnamed API key",
} as const;

/** What a connection is called, one with no name of its own by what it is. */
export function nameOf(
  connection: Pick<Connection, "name" | "source" | "kind">
): string {
  if (connection.name !== null) return connection.name;
  const core = coreKindOf(connection);
  return core === null ? "Unnamed connection" : UNNAMED[core];
}

/** Whose it is, for whoever sees everybody's. */
const personOf = ({ person }: Pick<Connection, "person">): string =>
  person.you ? "You" : (person.name ?? "Unnamed person");

/**
 * What it may do: in one line, and in what. `nameOf` gives a collection's or
 * a Single's name as the reader's own Content menu has it, or its address.
 */
export function mayOf(
  connection: Pick<Connection, "may" | "person">,
  nameOf: (slug: string) => string
): {
  what: string;
  where: string | null;
} {
  const { may, person } = connection;
  const named = may.collections?.map(nameOf).join(", ");
  const where =
    named === undefined ? "All collections" : named || noCollections;
  switch (may.level) {
    case "person":
      return person.you
        ? { what: "As you", where: "Everything you may do" }
        : {
            what: `As ${personOf(connection)}`,
            where: "Everything this person may do",
          };
    case "site":
      return { what: "What AI access allows", where: null };
    case "role":
      return { what: may.role ?? "A role", where: "What this role may do" };
    case "read":
      return { what: "Read only", where };
    case "draft":
      return { what: "Read, and write drafts", where };
  }
}

/** When and by whom a connection was made, under its name. */
export function madeLine(
  connection: Connection,
  { everybody, day }: { everybody: boolean; day: string }
): string {
  const { address } = connection;
  const core = coreKindOf(connection);
  const made =
    core === "sign-in"
      ? `signed in ${day}`
      : core === "agent-key"
        ? `API key, made ${day}`
        : `connected ${day}`;
  // What a plugin connects names itself: it stands with the address that was
  // given for it, or with the word that there is none.
  const from = address ?? (core === null ? noAddress : null);
  const parts = [
    ...(from === null ? [] : [from]),
    ...(everybody ? [personOf(connection)] : []),
    made,
  ];
  const line = parts.join(" · ");
  // A host is written as it is; words begin the line with a capital.
  return address === null ? line.charAt(0).toUpperCase() + line.slice(1) : line;
}

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/** "1 command-line sign-in and 2 agent passes". */
function countsOf(
  sources: readonly ConnectionSource[],
  counts: readonly ConnectionCount[]
): string {
  return LIST.format(
    counts.map(({ source, kind, count }) => {
      const words = sources.find(each => each.source === source)?.kinds[kind];
      return `${count} ${(count === 1 ? words?.one : words?.many) ?? kind}`;
    })
  );
}

const total = (counts: readonly { count: number }[]) =>
  counts.reduce((sum, { count }) => sum + count, 0);

/** What ends, whose it is, and what it takes to have it again. */
function endLines(
  sources: readonly ConnectionSource[],
  { of, ends, people, you }: ConnectionsEnding
): string[] {
  if (ends.length === 0) return [];
  const all = of === "everybody";
  const whose = all && people > 1 ? `, of ${people} people,` : "";
  const own = all && you ? ", your own included" : "";
  const again = [
    ...(ends.some(({ source }) => source !== AGENT_KEYS)
      ? ["People can sign in and connect again"]
      : []),
    ...(ends.some(({ source }) => source === AGENT_KEYS)
      ? ["an API key has to be made new"]
      : []),
  ].join("; ");
  return [
    `${countsOf(sources, ends)}${whose} ${total(ends) === 1 ? "is" : "are"} ended at once${own}.`,
    `${again.charAt(0).toUpperCase()}${again.slice(1)}.`,
  ];
}

/** What stays, and why: not this person's to end, too many, or not read. */
function restLines(
  sources: readonly ConnectionSource[],
  { leaves, overLimit, failed }: ConnectionsEnding
): string[] {
  const one = total(leaves) === 1;
  const unread = sources.filter(each => failed.includes(each.source));
  return [
    ...(leaves.length === 0
      ? []
      : [
          `${countsOf(sources, leaves)} ${one ? "stays" : "stay"}: you may not revoke ${one ? "it" : "them"}.`,
        ]),
    ...(overLimit.length === 0
      ? []
      : [
          `There are more than one go ends: ${total(overLimit)} will be left. Revoke all again to end them.`,
        ]),
    ...(unread.length === 0
      ? []
      : [
          `Can't be read now, so nothing of it is revoked: ${LIST.format(unread.map(each => each.title))}.`,
        ]),
  ];
}

/** What "revoke all" asks, a sentence for each thing to know before it. */
export function endingLines(
  sources: readonly ConnectionSource[],
  ending: ConnectionsEnding
): string[] {
  const rest = restLines(sources, ending);
  if (ending.ends.length > 0) return [...endLines(sources, ending), ...rest];
  // Nothing ends. That nothing is connected is true only where nothing stays.
  return rest.length === 0 ? [nothing] : [nothingToRevoke, ...rest];
}

/** What revoking one connection ends, before it is asked. */
export function revokeOneLines(connection: Connection): string {
  const name = nameOf(connection);
  const core = coreKindOf(connection);
  const agents = (connection.through ?? []).map(nameOf);
  if (core === "agent-key") {
    return `Whatever uses ${name} is refused from its next call. An API key has to be made new.`;
  }
  if (core === "agent-pass") {
    return `${name} is refused from its next call. The computer it works on stays signed in.`;
  }
  const back = connection.person.you
    ? "You can sign in again."
    : "This person can sign in again.";
  if (core === null) {
    return `${name} is refused from its next call. ${connection.person.you ? "You can connect it again." : "This person can connect it again."}`;
  }
  if (agents.length === 0) return `${name} is signed out at once. ${back}`;
  return `${name} and the ${agents.length === 1 ? "agent" : "agents"} working through it (${LIST.format(agents)}) are signed out at once. ${back}`;
}
