/**
 * The words of "Connected apps and devices", kept together so the page and
 * its tests read one copy.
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

export const CONNECTED_WORDS = {
  title: "Connected apps and devices",
  atOnce: "Revoking takes effect at once.",
  whileOff:
    "AI access is Off. These stay signed in but can't reach the site until it's on again.",
  revoke: "Revoke",
  revokeAll: "Revoke all",
  revokeAllMine: "Revoke all mine",
  computers: "Signed in from a computer",
  noneOfMine: ["None yet. Yours appear here once you run", "."],
  noneOfAnyone: [
    "None yet. They appear here once someone runs",
    "against this site.",
  ],
  none: "None yet.",
  local: [
    "Agents working on a copy on your own computer (",
    ") aren't listed.",
  ],
  loading: "Loading…",
  failed: "This part can't be loaded now.",
  allFailed: "Connected apps and devices could not be loaded.",
  retry: "Try again",
  more: "Show more",
  loadingMore: "Loading more…",
  through: "Working through this sign-in",
  unused: "Not used yet",
  noAddress: "No address given",
  noCollections: "No collections",
  cancel: "Cancel",
  revoking: "Revoking…",
  counting: "Counting what is connected…",
  nothing: "Nothing is connected now.",
  askAllTitle: "Revoke everything on this site?",
  askMineTitle: "Revoke everything of yours?",
  notRevoked: "Not revoked.",
} as const;

/** What a connection with no name of its own is called. */
export function nameOf({ name, kind }: Pick<Connection, "name" | "kind">) {
  if (name !== null) return name;
  if (kind === "sign-in") return "Unnamed computer";
  if (kind === "agent-pass") return "Unnamed agent";
  if (kind === "agent-key") return "Unnamed API key";
  return "Unnamed app";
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
    named === undefined
      ? "All collections"
      : named || CONNECTED_WORDS.noCollections;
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
  const { kind, address } = connection;
  const made =
    kind === "sign-in"
      ? `signed in ${day}`
      : kind === "agent-key"
        ? `API key, made ${day}`
        : `connected ${day}`;
  // What a plugin connects names itself: it stands with the address that was
  // given for it, or with the word that there is none.
  const core = ["sign-in", "agent-pass", "agent-key"].includes(kind);
  const from = address ?? (core ? null : CONNECTED_WORDS.noAddress);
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
export function countsOf(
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

/** What "revoke all" asks, a sentence for each thing to know before it. */
export function endingLines(
  sources: readonly ConnectionSource[],
  ending: ConnectionsEnding
): string[] {
  const titles = (names: readonly string[]) =>
    LIST.format(
      sources
        .filter(each => names.includes(each.source))
        .map(each => each.title)
    );
  const many = total(ending.ends);
  const whose =
    ending.of === "everybody" && ending.people > 1
      ? `, of ${ending.people} people,`
      : "";
  const own =
    ending.of === "everybody" && ending.you ? ", your own included" : "";
  const keys = ending.ends.some(({ source }) => source === AGENT_KEYS);
  const others = ending.ends.some(({ source }) => source !== AGENT_KEYS);
  const again = [
    ...(others ? ["People can sign in and connect again"] : []),
    ...(keys ? ["an API key has to be made new"] : []),
  ].join("; ");
  return [
    ...(many === 0
      ? []
      : [
          `${countsOf(sources, ending.ends)}${whose} ${many === 1 ? "is" : "are"} ended at once${own}.`,
          `${again.charAt(0).toUpperCase()}${again.slice(1)}.`,
        ]),
    ...(ending.leaves.length === 0
      ? []
      : [
          `${countsOf(sources, ending.leaves)} ${total(ending.leaves) === 1 ? "stays" : "stay"}: you may not revoke ${total(ending.leaves) === 1 ? "it" : "them"}.`,
        ]),
    ...(ending.overLimit.length === 0
      ? []
      : [
          `There are more than one go ends: ${total(ending.overLimit)} will be left. Revoke all again to end them.`,
        ]),
    ...(ending.failed.length === 0
      ? []
      : [
          `Can't be read now, so nothing of it is revoked: ${titles(ending.failed)}.`,
        ]),
  ];
}

/** What revoking one connection ends, before it is asked. */
export function revokeOneLines(connection: Connection): string {
  const name = nameOf(connection);
  const agents = (connection.through ?? []).map(nameOf);
  if (connection.kind === "agent-key") {
    return `Whatever uses ${name} is refused from its next call. An API key has to be made new.`;
  }
  if (connection.kind === "agent-pass") {
    return `${name} is refused from its next call. The computer it works on stays signed in.`;
  }
  const back = connection.person.you
    ? "You can sign in again."
    : "This person can sign in again.";
  if (connection.kind !== "sign-in") {
    return `${name} is refused from its next call. ${connection.person.you ? "You can connect it again." : "This person can connect it again."}`;
  }
  if (agents.length === 0) return `${name} is signed out at once. ${back}`;
  return `${name} and the ${agents.length === 1 ? "agent" : "agents"} working through it (${LIST.format(agents)}) are signed out at once. ${back}`;
}
