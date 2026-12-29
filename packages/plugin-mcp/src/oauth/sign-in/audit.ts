/**
 * What sign-in records in the audit log: a one-use code or a refresh token
 * presented a second time, which ends the connection. The row names the app,
 * and never holds what was presented.
 *
 * @module oauth/sign-in/audit
 */
import type { PluginAuditDeclaration } from "@nextlyhq/plugin-sdk";

import { APP_NAME_AUDIT_KEYS } from "../audit-facts";

/** The audit kinds sign-in writes. */
export const SIGN_IN_AUDIT_KINDS = {
  codeReplayed: "nextlyhq-plugin-mcp.ai-app.code-replayed",
  refreshReused: "nextlyhq-plugin-mcp.ai-app.refresh-token-reused",
} as const;

/** The kinds, as `contributes.audit` declares them. */
export const SIGN_IN_AUDIT: PluginAuditDeclaration = {
  kinds: [
    {
      kind: SIGN_IN_AUDIT_KINDS.codeReplayed,
      type: "security",
      label: "AI app's sign-in code used twice",
      metadataKeys: [...APP_NAME_AUDIT_KEYS],
    },
    {
      kind: SIGN_IN_AUDIT_KINDS.refreshReused,
      type: "security",
      label: "AI app's refresh token used twice",
      metadataKeys: [...APP_NAME_AUDIT_KEYS],
    },
  ],
};
