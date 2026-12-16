import type { PluginAuditKindDeclaration } from "@nextlyhq/plugin-sdk";

/*
 * Every kind begins with the package's slug in the activity log, as core
 * requires of a plugin's kinds (`@nextlyhq/plugin-ai` → `nextlyhq-plugin-ai`).
 */

/** The activity-log kinds a key change writes. */
export const KEY_AUDIT_KINDS = {
  added: "nextlyhq-plugin-ai.key-added",
  replaced: "nextlyhq-plugin-ai.key-replaced",
  removed: "nextlyhq-plugin-ai.key-removed",
} as const;

/** The activity-log kinds a role change writes. */
export const ROLE_AUDIT_KINDS = {
  set: "nextlyhq-plugin-ai.role-set",
  cleared: "nextlyhq-plugin-ai.role-cleared",
} as const;

/**
 * Every kind the package writes, with the metadata each may carry. A key's
 * rows carry which provider and through which door (`settings`, `api`,
 * `cli`), never the key or any part of it; core drops any key not listed.
 */
export const AI_AUDIT_KINDS: PluginAuditKindDeclaration[] = [
  {
    kind: KEY_AUDIT_KINDS.added,
    type: "settings",
    label: "AI provider key saved",
    metadataKeys: ["provider", "via"],
  },
  {
    kind: KEY_AUDIT_KINDS.replaced,
    type: "settings",
    label: "AI provider key replaced",
    metadataKeys: ["provider", "via"],
  },
  {
    kind: KEY_AUDIT_KINDS.removed,
    type: "settings",
    label: "AI provider key removed",
    metadataKeys: ["provider", "via"],
  },
  {
    kind: ROLE_AUDIT_KINDS.set,
    type: "settings",
    label: "AI model role set",
    metadataKeys: [
      "role",
      "provider",
      "model",
      "fallbackProvider",
      "fallbackModel",
      "via",
    ],
  },
  {
    kind: ROLE_AUDIT_KINDS.cleared,
    type: "settings",
    label: "AI model role cleared",
    metadataKeys: ["role", "via"],
  },
];
