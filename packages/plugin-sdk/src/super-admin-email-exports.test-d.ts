/**
 * A plugin's emails to the site's owners, as the SDK types them:
 * `defineSuperAdminEmail`, `contributes.superAdminEmails` and `ctx.notify`.
 *
 * What these pin: `ctx.notify` is optional, as it exists only for a plugin
 * that declares an email; `superAdmins` takes a declaration as its `event`,
 * so a bare event name (one the plugin never declared) does not compile; it
 * takes no recipient, sender, HTML or template of the plugin's own; `perDay`
 * is 1 to 3; and the result is exactly the five outcomes. Each is an
 * assertion the checker evaluates, so a widening fails here rather than at a
 * plugin author's start.
 */
import { expectTypeOf } from "vitest";

import {
  defineSuperAdminEmail,
  definePlugin,
  type PluginContext,
  type PluginNotifyApi,
  type SuperAdminEmailDeclaration,
  type SuperAdminEmailInput,
  type SuperAdminEmailProblem,
  type SuperAdminEmailResult,
  type SuperAdminEmailSkipReason,
} from "@nextlyhq/plugin-sdk";

const changed = defineSuperAdminEmail({
  event: "providers-changed",
  label: "AI providers changed in the config",
  why: "Content may now be sent to a new AI provider or address.",
  perDay: 1,
});

// The event keeps its literal type, and the declaration fits the list.
expectTypeOf(changed.event).toEqualTypeOf<"providers-changed">();
expectTypeOf(changed).toExtend<SuperAdminEmailDeclaration>();
definePlugin({
  name: "@acme/ai",
  version: "1.0.0",
  nextly: "*",
  contributes: { superAdminEmails: [changed] },
});

// `perDay` is 1 to 3 and nothing else.
expectTypeOf<SuperAdminEmailDeclaration["perDay"]>().toEqualTypeOf<
  1 | 2 | 3 | undefined
>();
expectTypeOf<{
  event: "x";
  label: string;
  why: string;
  perDay: 4;
}>().not.toExtend<SuperAdminEmailDeclaration>();

// Present only for a plugin that declares an email.
expectTypeOf<PluginContext["notify"]>().toEqualTypeOf<
  PluginNotifyApi | undefined
>();

declare const notify: PluginNotifyApi;

// Positive control: the declaration, with plain text, compiles.
void notify.superAdmins({
  event: changed,
  subject: "AI providers changed",
  body: "Added: Mistral (mistral)",
  dedupeKey: "provider-set:000000000007",
  adminPath: "/admin/settings/activity-log",
});

// A bare event name, declared nowhere, does not compile: `event` is a
// declaration, never a string.
expectTypeOf<{
  event: "providers-changed";
  subject: string;
  body: string;
}>().not.toExtend<SuperAdminEmailInput>();
expectTypeOf<
  Parameters<PluginNotifyApi["superAdmins"]>[0]["event"]
>().toEqualTypeOf<SuperAdminEmailDeclaration>();

// The input is exactly these five keys: no recipient, sender, copy, HTML,
// template or attachment the plugin could set.
expectTypeOf<keyof SuperAdminEmailInput>().toEqualTypeOf<
  "event" | "subject" | "body" | "dedupeKey" | "adminPath"
>();

// The result is exactly the five outcomes.
expectTypeOf<SuperAdminEmailResult>().toEqualTypeOf<
  | { status: "queued"; recipients: number }
  | { status: "skipped"; reason: SuperAdminEmailSkipReason }
  | { status: "refused"; reason: "rate-limited"; retryAfterMs: number }
  | { status: "invalid"; problem: SuperAdminEmailProblem }
  | { status: "unavailable" }
>();
expectTypeOf<SuperAdminEmailSkipReason>().toEqualTypeOf<
  | "not-production"
  | "held"
  | "turned-off"
  | "email-not-configured"
  | "no-recipients"
  | "duplicate"
>();
expectTypeOf<ReturnType<PluginNotifyApi["superAdmins"]>>().toEqualTypeOf<
  Promise<SuperAdminEmailResult>
>();
