/**
 * What each of an AI app's levels is called and lets the app do, in one place
 * for the page a person allows an app on and for Settings › AI › AI apps. The
 * words follow the tools the MCP endpoint serves: they name drafts and uploads
 * only where a tool makes them.
 *
 * @module admin/level-words
 */
import type { ToolsDo } from "./contract";

/** How much an app may do, as `ceiling.ts` names it. */
type Level = "read" | "draft";

/** A level as a page says it. */
export interface LevelWords {
  readonly name: string;
  readonly does: string;
  /** Before what an app may do it in: "It can … all 3 collections". */
  readonly can: string;
}

function readWords({ readContent, listMedia }: ToolsDo): LevelWords {
  const reads = !readContent
    ? "See what content there is and where it stands in review."
    : listMedia
      ? "Find and read your content and media."
      : "Find and read your content.";
  return { name: "Read only", does: `${reads} Change nothing.`, can: "read" };
}

/** The words of `all` that are there, as a list: "a, b and c". */
function listed(all: readonly (string | false)[]): string {
  const words = all.filter(word => word !== false);
  const last = words.pop() ?? "";
  return words.length === 0 ? last : `${words.join(", ")} and ${last}`;
}

/** What the tools change, as a level is called by it; none where they only read. */
function acts(tools: ToolsDo): (string | false)[] {
  return [
    tools.writeDrafts && "write drafts",
    // An upload goes without saying beside the drafts it is for.
    tools.uploadMedia && !tools.writeDrafts && "upload media",
    tools.submitForReview && "submit for review",
  ];
}

/** What `level` is, with the tools there are: every change a tool makes is said. */
export function levelWords(level: Level, tools: ToolsDo): LevelWords {
  const changes = listed(acts(tools));
  if (level === "read" || changes === "") return readWords(tools);
  const all = listed(["read", ...acts(tools)]);
  const does = listed([
    tools.writeDrafts && "create and edit drafts",
    tools.uploadMedia && "upload media",
    tools.submitForReview && "submit work for a person to review",
  ]);
  return {
    name:
      changes === "submit for review"
        ? "Read, and submit for review"
        : `R${all.slice(1)}`,
    does: `Also ${does}. It can’t ${
      tools.writeDrafts ? "" : "edit content, "
    }publish or delete.`,
    can: `${all} in`,
  };
}

/** Why an app that asked for more than reading can't have it here. */
export function withheldWords(
  app: string,
  by: "site" | "role",
  tools: ToolsDo
): string {
  const changes = listed(acts(tools));
  const asked = `${app} asked to ${
    changes === "" ? "do more than read" : `${changes} too`
  }.`;
  return by === "site"
    ? `${asked} On this site AI apps can only read for now; someone who manages AI access can change that in Settings › AI › Access.`
    : `${asked} Your role can’t ${
        tools.writeDrafts ? "create drafts" : "change content"
      }, so it can only read.`;
}
