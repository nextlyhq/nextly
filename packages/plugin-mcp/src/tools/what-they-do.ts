/**
 * What the endpoint's tools let an AI app do, from the tools it serves: what
 * the admin's pages say of an app's levels. A page promises nothing no tool
 * does, and says what a tool does from the day the endpoint serves it.
 *
 * @module tools/what-they-do
 */
import type { ToolsDo } from "../admin/contract";

/** What tools of these names do. */
export function toolsDo(names: ReadonlySet<string>): ToolsDo {
  const has = (...tools: string[]) => tools.every(tool => names.has(tool));
  return {
    readContent: has("find_entries", "get_entry"),
    listMedia: has("list_media"),
    submitForReview: has("submit_for_review"),
    writeDrafts: has("create_draft", "update_draft"),
    uploadMedia: has("upload_media"),
  };
}
