/**
 * `ctx.auth.aiAppPasses`: how a plugin that opens a door for AI apps asks
 * core for the passes those apps hold, without holding any token itself.
 *
 * Core issues, checks, renews and ends every AI-app pass, and stores only
 * hashes. The plugin passes through what the app presents and what core
 * hands back. It can never name the person a pass acts for: a pass is begun
 * only from the person's own signed-in admin session, on a POST that passes
 * the admin's cross-site check, for an audience the plugin registered, and
 * is then exchanged by the one-use code that consent handed out, by the
 * client it was for, with its PKCE verifier.
 *
 * Only a plugin that declares `capabilities.auth.aiAppPasses` is given these
 * calls (`plugins/plugin-auth-provider`).
 *
 * @module auth/cli-credentials/ai-app-passes
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";

import {
  fitsByteColumn,
  type AiAppConsent,
  type AiAppPassTokens,
  type CliCredentialRefusal,
  type CliCredentialService,
} from "./service";

/**
 * Why an AI-app pass, its code or its refresh token was refused. A door
 * answers every reason alike, as an invalid or expired credential.
 *
 * @experimental
 */
export type AiAppPassRefusal = CliCredentialRefusal;

/**
 * An answer from `ctx.auth.aiAppPasses`: what was asked for, or why not.
 *
 * @experimental
 */
export type AiAppPassResult<T> =
  | ({ ok: true } & T)
  | { ok: false; reason: AiAppPassRefusal };

/**
 * An AI-app pass an access token was accepted for: the connection it was
 * issued for and the person it acts for, never a token or a hash.
 *
 * @experimental
 */
export interface CheckedAiAppPass {
  credentialId: string;
  connectionId: string;
  userId: string;
  /** The app's name as its door gave it at consent, or null. */
  appName: string | null;
  /** The audience the pass was consented for, which the door serves. */
  audience: string;
  /** When the access token checked expires, from its `exp` claim. */
  expiresAt: Date;
  /** The client the pass was issued to. */
  clientId: string;
  /** What the person allowed, in the door's own words, or null. */
  scope: string | null;
}

/**
 * `ctx.auth.aiAppPasses`, for a plugin that opens a door for AI apps.
 *
 * @experimental
 */
export interface AiAppPasses {
  /**
   * Register an audience this plugin's door serves, such as its address,
   * at boot (in `init`). A consent is begun only for an audience its plugin
   * registered, and one audience belongs to one plugin: another plugin
   * registering it is refused, which fails that plugin's boot. Registering
   * the same audience again is harmless. At most 512 characters, an
   * absolute http(s) address. Once every plugin's `init` has run, a call
   * throws: a door's audiences are fixed for the life of the boot.
   */
  registerAudience(audience: string): void;
  /**
   * The signed-in person's consent to a pass for `connectionId`, the id the
   * plugin gave the connection they just allowed, for `audience`, the
   * resource the pass is for (one this plugin registered, as the app named it
   * in its `resource` parameter).
   *
   * `request` must be the consent page's POST, passing the admin's cross-site
   * check (the CSRF token in the `x-csrf-token` header or as `csrfToken` in a
   * JSON body); anything else is refused as `invalid`. The person is the one
   * signed in to the admin on it; without one it is refused as `account`.
   *
   * The code is bound to the AI app that asked: its `clientId`, the
   * `redirectUri` it gave, and its PKCE `codeChallenge` (S256 only: 43
   * base64url characters). `scope` is what the person allowed, in the door's
   * own words, kept for it and read back by `check` and `rotate`.
   *
   * Answers the one-use code the app exchanges with {@link AiAppPasses.issue}
   * within 10 minutes. A connection id that already has a pass is refused.
   */
  beginConsent(
    request: Request,
    input: {
      connectionId: string;
      appName?: string | null;
      audience: string;
      clientId: string;
      redirectUri: string;
      codeChallenge: string;
      scope?: string | null;
    }
  ): Promise<AiAppPassResult<AiAppConsent>>;
  /**
   * Exchange the one-use code for a 15-minute access token and a refresh
   * token, by the client it was consented for, naming the same redirect
   * address, with the PKCE verifier whose SHA-256 is its challenge. A code
   * presented a second time, or with any other client, address or verifier,
   * ends every token of its connection: a wrong redeemer cannot try again.
   */
  issue(
    grantCode: string,
    input: { codeVerifier: string; clientId: string; redirectUri: string }
  ): Promise<AiAppPassResult<AiAppPassTokens>>;
  /**
   * Accept an access token at the AI apps' door that serves `audience`:
   * issued by this site for an AI-app pass consented for that audience,
   * whose connection still stands, whose person is active and has had no
   * sessions ended since the consent, and still holds every role they held
   * then. Read from the database on every call. A token for another
   * audience, or none, is refused as invalid like any other, and so is any
   * token asked about for an audience this plugin did not register.
   */
  check(
    accessToken: string,
    input: { audience: string }
  ): Promise<AiAppPassResult<{ pass: CheckedAiAppPass }>>;
  /**
   * Replace the refresh token and issue a new access token, for the client
   * the pass was issued to. A refresh token presented a second time, or by
   * another client, ends every token of its connection.
   */
  rotate(
    refreshToken: string,
    input: { clientId: string }
  ): Promise<AiAppPassResult<AiAppPassTokens>>;
  /**
   * End every token of a connection now, as when the person or an owner
   * revokes it: from its next call, each is refused. Only a connection whose
   * pass is for an audience this plugin registered; any other changes
   * nothing, as an unknown one does.
   */
  end(input: { connectionId: string }): Promise<void>;
  /**
   * Revoke by token, for the door's revocation endpoint: given an access
   * token, a refresh token or a one-use code of one of this site's AI-app
   * passes, end its connection as {@link AiAppPasses.end} does. Anything else
   * (an unknown value, an expired token, another kind of credential, a pass
   * for an audience another plugin registered) changes nothing and answers
   * the same, so the endpoint can answer 200 whatever it was given and reveal
   * nothing.
   */
  revoke(token: string): Promise<void>;
}

/**
 * Which audiences each plugin's door serves, for one boot: one audience
 * belongs to one plugin.
 */
export interface AiAppAudiences {
  /**
   * Record `audience` as `plugin`'s; throws when another plugin holds it, and
   * once the registry is closed.
   */
  register(plugin: string, audience: string): void;
  /** Whether `plugin` registered `audience`. */
  owns(plugin: string, audience: string): boolean;
  /** The audiences `plugin` registered, in no particular order. */
  heldBy(plugin: string): readonly string[];
  /**
   * End registration, once every plugin's `init` has run: the audiences the
   * boot started with are the ones its doors serve, and a later call, from a
   * route or `onReady`, throws rather than widening a plugin's reach while
   * the site serves.
   */
  close(): void;
}

/** The longest audience a plugin may register, as a pass's column holds it. */
const AUDIENCE_MAX = 512;

/** A registry of audiences, empty, for one boot. */
export function aiAppAudiences(): AiAppAudiences {
  const owners = new Map<string, string>();
  let closed = false;
  return {
    register(plugin, audience) {
      if (closed) {
        // A plugin's mistake rather than a caller's, so it throws where the
        // author sees it: audiences are registered in `init`.
        throw NextlyError.forbidden({
          logContext: {
            reason: "ai-app-audience-registered-after-boot",
            plugin,
            audience,
            hint: "register each audience your door serves with ctx.auth.aiAppPasses.registerAudience in init",
          },
        });
      }
      if (!isAbsoluteAddress(audience)) {
        throw NextlyError.validation({
          errors: [
            {
              path: "audience",
              code: "INVALID",
              message:
                "An AI-app pass's audience is an absolute http(s) address of at most 512 characters.",
            },
          ],
          logContext: { plugin },
        });
      }
      const owner = owners.get(audience);
      if (owner !== undefined && owner !== plugin) {
        throw NextlyError.conflict({
          logContext: {
            reason: "ai-app-audience-registered-twice",
            plugin,
            owner,
            audience,
          },
        });
      }
      owners.set(audience, plugin);
    },
    owns(plugin, audience) {
      return owners.get(audience) === plugin;
    },
    heldBy(plugin) {
      return [...owners]
        .filter(([, owner]) => owner === plugin)
        .map(([audience]) => audience);
    },
    close() {
      closed = true;
    },
  };
}

/**
 * Whether `value` is an absolute web address that fits a pass's audience
 * column. An audience names the door a token is for, so only http(s) is one;
 * `new URL` alone also takes javascript:, data: and custom schemes.
 */
function isAbsoluteAddress(value: unknown): value is string {
  // The same byte limit the token service holds a consent's audience to.
  if (!fitsByteColumn(value, AUDIENCE_MAX)) return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** What `ctx.auth.aiAppPasses` is built from, for one plugin. */
export interface AiAppPassesDeps {
  /** The plugin these calls belong to, by its boot-time name. */
  plugin: string;
  /** The token service over the site's database and secret. */
  credentials: () => CliCredentialService;
  /**
   * The person signed in to the admin on a request, with the checks
   * `ctx.auth.currentUser` makes, and the session epoch their token was
   * signed at, read from the verified token; or null.
   */
  currentSession: (
    request: Request
  ) => Promise<{ id: string; sessionEpoch: number } | null>;
  /** The admin's own cross-site check, as `ctx.auth.verifyCsrf` makes it. */
  verifyCsrf: (request: Request) => Promise<{ valid: boolean }>;
  /** The audiences each plugin registered at this boot. */
  audiences: () => AiAppAudiences;
}

/** `ctx.auth.aiAppPasses` over the token service. */
export function createAiAppPasses(deps: AiAppPassesDeps): AiAppPasses {
  return Object.freeze<AiAppPasses>({
    registerAudience(audience) {
      deps.audiences().register(deps.plugin, audience);
    },

    async beginConsent(request, input) {
      // The consent page's own POST, past the admin's cross-site check, for
      // an audience this plugin's door serves: checked before the session is
      // read, so a forged or misdirected request learns nothing more.
      if (
        request.method !== "POST" ||
        !deps.audiences().owns(deps.plugin, input.audience) ||
        !(await deps.verifyCsrf(request)).valid
      ) {
        return { ok: false, reason: "invalid" };
      }
      const person = await deps.currentSession(request);
      if (person === null) return { ok: false, reason: "account" };
      return deps.credentials().beginAiAppConsent({
        userId: person.id,
        // The epoch the session was signed at, not the one the person holds
        // now: the session check is cached for a few seconds, so a session
        // ended on another instance may still be admitted here, and a pass
        // recorded at the new epoch would outlive the sessions it came from.
        // The token service refuses the consent when the two differ.
        sessionEpoch: person.sessionEpoch,
        connectionId: input.connectionId,
        appName: input.appName ?? null,
        audience: input.audience,
        clientId: input.clientId,
        redirectUri: input.redirectUri,
        codeChallenge: input.codeChallenge,
        scope: input.scope ?? null,
      });
    },

    issue(grantCode, input) {
      // Only a code for one of this plugin's audiences, as for `check`.
      return deps
        .credentials()
        .issueAiAppPass(grantCode, input, deps.audiences().heldBy(deps.plugin));
    },

    async check(accessToken, { audience }) {
      // Only at a door this plugin serves: another plugin's audience is
      // refused before any token is read, as a token for another door is.
      if (!deps.audiences().owns(deps.plugin, audience)) {
        return { ok: false, reason: "invalid" };
      }
      const verified = await deps
        .credentials()
        .verifyAiAppPass(accessToken, audience);
      if (!verified.ok) return verified;
      const { credential, expiresAt } = verified;
      if (
        credential.purpose !== "ai-app-pass" ||
        credential.connectionId === null ||
        credential.audience === null ||
        credential.clientId === null
      ) {
        // The AI apps' door accepts no other purpose, and every AI-app pass
        // names its connection; anything else is a fault, never a caller.
        throw NextlyError.internal({
          logContext: { reason: "ai-app-pass-without-connection" },
        });
      }
      return {
        ok: true,
        pass: {
          credentialId: credential.credentialId,
          connectionId: credential.connectionId,
          userId: credential.userId,
          appName: credential.agentName,
          audience: credential.audience,
          expiresAt,
          clientId: credential.clientId,
          scope: credential.scope,
        },
      };
    },

    rotate(refreshToken, input) {
      // As `issue`: another plugin's refresh token is refused, ending nothing.
      return deps
        .credentials()
        .renewAiAppPass(
          refreshToken,
          input,
          deps.audiences().heldBy(deps.plugin)
        );
    },

    async end({ connectionId }) {
      // Only a connection whose pass is for an audience this plugin serves:
      // another plugin's connection changes nothing, as an unknown one does.
      await deps
        .credentials()
        .endAiAppConnection(
          connectionId,
          "connection-revoked",
          deps.audiences().heldBy(deps.plugin)
        );
    },

    async revoke(token) {
      // As `end`: another plugin's token changes nothing and answers the
      // same, so the revocation endpoint learns nothing from it.
      await deps
        .credentials()
        .revokeAiAppToken(token, deps.audiences().heldBy(deps.plugin));
    },
  });
}
