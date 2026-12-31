/**
 * Type-level test: the experimental auth surface is re-exported from the SDK
 * boundary (D71/D57). Checked by `tsc --noEmit` (check-types). Using each export
 * in a type position makes the compiler error if any is missing.
 */
import type {
  AIAccessLevel,
  AiAppCeiling,
  AiAppConsent,
  AiAppPasses,
  AiAppPassHold,
  AiAppPassRefusal,
  AiAppPassResult,
  AiAppPassTokens,
  CheckedAiAppPass,
  AuthInput,
  AuthLimitAnswer,
  AuthOutcome,
  AuthStrategy,
  Challenge,
  ChallengeDefinition,
  AuthHooks,
  AuthHookName,
  PluginAiAccess,
  PluginAuthApi,
} from "@nextlyhq/plugin-sdk";

type _AuthSurface = [
  AuthInput,
  AuthLimitAnswer,
  AuthOutcome,
  AuthStrategy,
  Challenge,
  ChallengeDefinition,
  AuthHooks,
  AuthHookName,
];

// Exercise the discriminated union so a regression in AuthOutcome surfaces here.
const _outcome: AuthOutcome = { type: "pass" };
void _outcome;

// A strategy may answer the sign-in limiter, synchronously or not, and one
// written before it could still type-checks: the member is optional.
const _keyed: AuthStrategy = {
  name: "username",
  authenticate: () => Promise.resolve({ type: "pass" }),
  limitKey: ({ body }) =>
    typeof body.username === "string"
      ? { handles: true, key: body.username }
      : { handles: false },
};
const _unkeyed: AuthStrategy = {
  name: "legacy",
  authenticate: () => Promise.resolve({ type: "pass" }),
};
const _answer: Promise<AuthLimitAnswer> = Promise.resolve({
  handles: true,
  key: null,
});
void _keyed;
void _unkeyed;
void _answer;
export type { _AuthSurface };

// The AI-app pass calls on `ctx.auth`, and what they answer. A refusal names
// its reason; an accepted check names the connection and the person, never a
// token.
type _AiAppPassSurface = [
  AiAppCeiling,
  AiAppConsent,
  AiAppPasses,
  AiAppPassRefusal,
  AiAppPassTokens,
  CheckedAiAppPass,
];
const _refused: AiAppPassResult<{ pass: CheckedAiAppPass }> = {
  ok: false,
  reason: "revoked",
};
// A refusal that ends nothing has a reason of its own, which a door answers
// as "try again later" rather than as an invalid token.
const _held: AiAppPassHold = "ai-access-off";
const _heldBack: AiAppPassResult<{ pass: CheckedAiAppPass }> = {
  ok: false,
  reason: _held,
};
void _heldBack;
const _notAllowed: AiAppPassHold = "person-not-allowed";
void _notAllowed;
const _checked: AiAppPassResult<{ pass: CheckedAiAppPass }> = {
  ok: true,
  pass: {
    credentialId: "ncc_00000000000000000000000000000001",
    connectionId: "connection-1",
    userId: "u1",
    appName: null,
    audience: "https://site.example/admin/api/mcp",
    expiresAt: new Date(0),
    clientId: "https://app.example/oauth/client.json",
    scope: null,
    ceiling: { level: "draft", collections: ["posts"] },
  },
};
declare const _auth: PluginAuthApi;
const _check: Promise<AiAppPassResult<{ pass: CheckedAiAppPass }>> | undefined =
  _auth.aiAppPasses?.check("token", {
    audience: "https://site.example/admin/api/mcp",
  });
// Present only for a plugin that declares the capability.
const _passes: AiAppPasses | undefined = _auth.aiAppPasses;
// Revoking by token answers nothing whatever it was given (RFC 7009).
const _revoke: Promise<void> | undefined = _passes?.revoke("token");
// The code is exchanged by the app it was consented for, with its verifier,
// and renewed by that client.
const _issue: Promise<AiAppPassResult<AiAppPassTokens>> | undefined =
  _passes?.issue("code", {
    codeVerifier: "verifier",
    clientId: "https://app.example/oauth/client.json",
    redirectUri: "http://127.0.0.1:33418/callback",
  });
const _rotate: Promise<AiAppPassResult<AiAppPassTokens>> | undefined =
  _passes?.rotate("refresh", {
    clientId: "https://app.example/oauth/client.json",
  });
// A door registers its path, and reads back the audience core made of it, or
// null on a site with no configured address.
const _audience: string | null | undefined =
  _passes?.registerAudience("/admin/api/mcp");
void _audience;
// A consent records what the person allowed: read off the call's own type, so
// a `beginConsent` that makes `ceiling` optional, or takes another shape for
// it, fails here. `RequiredKey` is `false` for an optional member.
type _ConsentInput = Parameters<AiAppPasses["beginConsent"]>[1];
type RequiredKey<T, K extends keyof T> =
  Record<never, never> extends Pick<T, K> ? false : true;
const _ceilingIsRequired: RequiredKey<_ConsentInput, "ceiling"> = true;
const _ceilingIsTheExportedShape: AiAppCeiling = {} as _ConsentInput["ceiling"];
void _ceilingIsRequired;
// The AI access answer: two keys, both readonly, the level in core's own
// words. `Same` compares the two shapes exactly, a `readonly` included, so a
// key added, dropped or made writable fails here.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
const _aiAccessShape: Same<
  PluginAiAccess,
  { readonly level: AIAccessLevel; readonly paused: boolean }
> = true;
const _mayConnect: Promise<boolean> | undefined = _passes?.mayConnect(
  new Request("https://site.example/consent")
);
void _mayConnect;
const _aiAccess: Promise<PluginAiAccess> | undefined = _auth.aiAccess?.();
void _aiAccessShape;
void _aiAccess;
void _ceilingIsTheExportedShape;
void _refused;
void _checked;
void _check;
void _revoke;
void _issue;
void _rotate;
export type { _AiAppPassSurface };
