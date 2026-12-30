/**
 * What the endpoint's tools let an AI app do, from the tools it serves: what
 * the admin's pages say of an app's levels. A page promises nothing no tool
 * does, and says what a tool does from the day the endpoint serves it.
 *
 * @module tools/what-they-do
 */
import type { ToolsDo } from "../admin/contract";

import { SUBMIT_FOR_REVIEW_TOOL } from "./changing";

/** What the tools `served` names do: `declaredInputs`, or any set of names. */
export function toolsDo(served: {
  readonly has: (name: string) => boolean;
}): ToolsDo {
  const has = (...tools: string[]) => tools.every(tool => served.has(tool));
  return {
    readContent: has("find_entries", "get_entry"),
    listMedia: has("list_media"),
    submitForReview: has(SUBMIT_FOR_REVIEW_TOOL),
    writeDrafts: has("create_draft", "update_draft"),
    uploadMedia: has("upload_media"),
  };
}
