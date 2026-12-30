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

/** What `level` is, with the tools there are. */
export function levelWords(level: Level, tools: ToolsDo): LevelWords {
  if (level === "draft" && tools.writeDrafts) {
    return {
      name: "Read and write drafts",
      does: `Also create and edit drafts${
        tools.uploadMedia ? " and upload media" : ""
      }. It can’t publish or delete.`,
      can: "read and write drafts in",
    };
  }
  if (level === "draft" && tools.submitForReview) {
    return {
      name: "Read, and submit for review",
      does: "Also submit work for a person to review. It can’t edit content, publish or delete.",
      can: "read and submit for review in",
    };
  }
  return readWords(tools);
}

/** What an app that asked for more than reading asked for, as the tools have it. */
function askedFor({ writeDrafts, submitForReview }: ToolsDo): string {
  if (writeDrafts) return "write drafts too";
  return submitForReview ? "submit for review too" : "do more than read";
}

/** Why an app that asked for more than reading can't have it here. */
export function withheldWords(
  app: string,
  by: "site" | "role",
  tools: ToolsDo
): string {
  const asked = `${app} asked to ${askedFor(tools)}.`;
  return by === "site"
    ? `${asked} On this site AI apps can only read for now; an owner can change that in Settings › AI › Access.`
    : `${asked} Your role can’t ${
        tools.writeDrafts ? "create drafts" : "change content"
      }, so it can only read.`;
}
