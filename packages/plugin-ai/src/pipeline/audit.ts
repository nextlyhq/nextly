import type { PluginAuditKindDeclaration } from "@nextlyhq/plugin-sdk";

/** The activity-log kind a run writes when its result is kept as a draft. */
export const DRAFT_AUDIT_KINDS = {
  saved: "nextlyhq-plugin-ai.draft-saved",
} as const;

/** Each kind, with the metadata its rows may carry: names and ids, never what was written. */
export const RUN_AUDIT_KINDS: PluginAuditKindDeclaration[] = [
  {
    kind: DRAFT_AUDIT_KINDS.saved,
    type: "content",
    label: "AI result saved as a draft",
    metadataKeys: ["madeBy", "task", "collection", "entryId", "field"],
    heldToEntry: true,
  },
];
