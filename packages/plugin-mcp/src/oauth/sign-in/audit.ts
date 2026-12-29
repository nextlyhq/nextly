/**
 * What sign-in records in the audit log, each about the person whose
 * connection it was: a one-use code or a refresh token presented a second
 * time, which ends the connection, and one that ended because the person had
 * more to the app than one may. A row names the app the connection was with,
 * `presentedAs` the client ID that presented a token of another's, and it never
 * holds what was presented.
 *
 * @module oauth/sign-in/audit
 */
import type { PluginAuditDeclaration } from "@nextlyhq/plugin-sdk";

import { APP_NAME_AUDIT_KEYS } from "../audit-facts";

/** The audit kinds sign-in writes. */
export const SIGN_IN_AUDIT_KINDS = {
  codeReplayed: "nextlyhq-plugin-mcp.ai-app.code-replayed",
  refreshReused: "nextlyhq-plugin-mcp.ai-app.refresh-token-reused",
  replaced: "nextlyhq-plugin-mcp.ai-app.connection-replaced",
} as const;

/** The kinds, as `contributes.audit` declares them. */
export const SIGN_IN_AUDIT: PluginAuditDeclaration = {
  kinds: [
    {
      kind: SIGN_IN_AUDIT_KINDS.codeReplayed,
      type: "security",
      label: "AI app's sign-in code used twice",
      metadataKeys: [...APP_NAME_AUDIT_KEYS, "presentedAs"],
    },
    {
      kind: SIGN_IN_AUDIT_KINDS.refreshReused,
      type: "security",
      label: "AI app's refresh token used twice",
      metadataKeys: [...APP_NAME_AUDIT_KEYS, "presentedAs"],
    },
    {
      kind: SIGN_IN_AUDIT_KINDS.replaced,
      type: "agents",
      label: "AI app's longest unused connection ended for a new one",
      metadataKeys: [...APP_NAME_AUDIT_KEYS, "mostPerApp"],
    },
  ],
};
