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
 * client it was for, with its PKCE verifier. Each pass records the plugin
 * that began it and what the person allowed, and answers to no other plugin.
 *
 * While the site's AI access is off, no pass is begun, issued, accepted or
 * renewed: these calls refuse by themselves, whatever the plugin checked,
 * with a reason of its own ({@link AiAppPassHold}). Nothing is ended or spent
 * by that, so what was refused works once it is back on. The same holds for a
 * person the site does not let connect AI apps, its own setting. The
 * command line's own sign-ins and agent passes, which the same token service
 * issues, are not judged here.
 *
 * Only a plugin that declares `capabilities.auth.aiAppPasses` is given these
 * calls (`plugins/plugin-auth-provider`).
 *
 * @module auth/cli-credentials/ai-app-passes
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";
import { getNextlyLogger } from "../../observability/logger";
import type { PluginAiAccess } from "../plugin-ai-access";

import type { AiAppCeiling } from "./ai-app-ceiling";
import {
  fitsByteColumn,
  type AiAppConsent,
  type AiAppPassAsker,
  type AiAppPassHold,
  type AiAppPassTokens,
  type CliCredentialRefusal,
  type CliCredentialService,
} from "./service";

/**
 * Why an AI-app pass, its code or its refresh token was refused. A door
 * answers every reason alike, as an invalid or expired credential, except an
 * {@link AiAppPassHold}: the connection stands and the same code or token
 * works later, so a door answers "try again later" (503).
 *
 * @experimental
 */
export type AiAppPassRefusal = CliCredentialRefusal | AiAppPassHold;

/**
 * An answer from `ctx.auth.aiAppPasses`: what was asked for, or why not.
 *
 * @experimental
 */
export type AiAppPassResult<T> =
  | ({ ok: true } & T)
  | {
      ok: false;
      reason: AiAppPassRefusal;
      /**
       * From `issue` and `rotate` alone: the connection of the code or refresh
       * token presented, where this site issued it and its connection is over,
       * for a plugin that keeps a record of its own. `userId` is the person
       * the pass acted for, `clientId` the client it was issued to, whichever
       * presented it, and `endedNow` whether presenting it is what ended the
       * connection.
       */
      over?: {
        connectionId: string;
        userId: string;
        clientId: string;
        endedNow: boolean;
      };
    };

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
  /** What the person allowed, as `beginConsent` was given it. */
  ceiling: AiAppCeiling;
}

/**
 * `ctx.auth.aiAppPasses`, for a plugin that opens a door for AI apps.
 *
 * @experimental
 */
export interface AiAppPasses {
  /**
   * Register a door this plugin serves, by its path from the site's root as
   * a request reaches it (`/admin/api/mcp`), at boot (in `init`), and answer
   * the audience core made of it: the site's configured address
   * (`NEXT_PUBLIC_APP_URL`, and only that) joined to the path, in canonical
   * form (scheme
   * and host in lower case, no default port). That one string is the
   * plugin's for everything else: its protected-resource metadata's
   * `resource`, `beginConsent`'s `audience`, its challenge's `resource`, so
   * the three never drift.
   *
   * A path that is not already canonical (no leading slash, a trailing one,
   * a query or fragment, percent-encoding, an empty, `.` or `..` segment, an
   * absolute URL) is refused. On a site with no configured address nothing
   * is registered and the answer is null: the door then takes no AI-app
   * pass, and the site still starts. A request's own Host is never taken as
   * the site's. A consent is begun
   * only for an audience its plugin registered, and one audience belongs to
   * one plugin: another plugin registering it is refused, which fails that
   * plugin's boot. Registering the same door again is harmless. The audience
   * is at most 512 UTF-8 bytes. Once every plugin's `init` has run, a call
   * throws: a door's audiences are fixed for the life of the boot.
   */
  registerAudience(path: string): string | null;
  /**
   * Whether the person signed in to the admin on `request` may connect AI
   * apps, as the site's setting has it now, so a consent page can say so
   * before anything is fetched. It answers only who: not whether AI access is
   * off, which `ctx.auth.aiAccess` answers. False with nobody signed in.
   * Throws `SERVICE_UNAVAILABLE` when it cannot be read, so that nobody is
   * told their role may not. `beginConsent` decides again by itself, and
   * begins nothing then.
   */
  mayConnect(request: Request): Promise<boolean>;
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
   * `ceiling` is what the person allowed in core's terms, read back by
   * `check`: the level, `read` or `draft`, and, when they named any, the only
   * collections the app may work in, as 1 to 500 slugs, each once. Anything
   * else in it, an unknown key included, is refused as `invalid`, so a limit
   * core does not know is never dropped.
   *
   * The pass is this plugin's: no other plugin can exchange, check, renew,
   * end or revoke it, even one that registers the same audience at a later
   * start. A plugin whose name is longer than 255 UTF-8 bytes cannot begin
   * one, and is refused as `invalid`.
   *
   * Answers the one-use code the app exchanges with {@link AiAppPasses.issue}
   * within 10 minutes. A connection id that already has a pass is refused.
   * While the site's AI access is off, a signed-in person's consent is
   * refused as `ai-access-off`, recording nothing, and one of a person the
   * site does not let connect AI apps as `person-not-allowed`.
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
      ceiling: AiAppCeiling;
    }
  ): Promise<AiAppPassResult<AiAppConsent>>;
  /**
   * Exchange the one-use code for a 15-minute access token and a refresh
   * token, by the client it was consented for, naming the same redirect
   * address, with the PKCE verifier whose SHA-256 is its challenge. A code
   * presented a second time, or with any other client, address or verifier,
   * ends every token of its connection: a wrong redeemer cannot try again.
   * While the site's AI access is off, a good code is refused as
   * `ai-access-off` and not spent: it stays good for the rest of its 10
   * minutes, so answer "try again later" (503). So is one whose person may
   * not connect AI apps for now, as `person-not-allowed`. Any other code is
   * refused as at any level.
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
   * token asked about for an audience this plugin did not register, one of a
   * pass another plugin issued, and one of a pass that records no issuer or
   * no ceiling: its person connects the app again. While the site's AI
   * access is off, a token that would be accepted is refused as
   * `ai-access-off`: the connection stands and the same token works later, so
   * answer "try again later" (503). So is one whose person may not connect AI
   * apps for now, as `person-not-allowed`. Any other is refused as at any
   * level.
   */
  check(
    accessToken: string,
    input: { audience: string }
  ): Promise<AiAppPassResult<{ pass: CheckedAiAppPass }>>;
  /**
   * Replace the refresh token and issue a new access token, for the client
   * the pass was issued to. A refresh token presented a second time, or by
   * another client, ends every token of its connection. While the site's AI
   * access is off, the current token is refused as `ai-access-off` and not
   * spent: the connection stands and the same token works later, so answer
   * "try again later" (503), never `invalid_grant`, or the app throws it away.
   * So is one whose person may not connect AI apps for now, as
   * `person-not-allowed`. Any other token is refused as at any level.
   */
  rotate(
    refreshToken: string,
    input: { clientId: string }
  ): Promise<AiAppPassResult<AiAppPassTokens>>;
  /**
   * End every token of a connection now, as when the person or an owner
   * revokes it: from its next call, each is refused. Only a connection whose
   * pass this plugin issued, for an audience it registered; any other changes
   * nothing, as an unknown one does. A pass that records no issuer, which is
   * refused everywhere, is ended by the plugin that registered its audience.
   * Works at every AI access level, as {@link AiAppPasses.revoke} does.
   */
  end(input: { connectionId: string }): Promise<void>;
  /**
   * The id each of these connections goes by in the activity log, by the
   * connection's own id: what a row names its calls and changes by, for a filter
   * of the log by connection (`contributes.audit.filters`, on `credentialId`).
   * Ended connections included, since their rows stay. Only this plugin's own;
   * any other is left out. At most 500 at once. An id, never a token or a hash.
   */
  credentialIds(
    connectionIds: readonly string[]
  ): Promise<ReadonlyMap<string, string>>;
  /**
   * Revoke by token, for the door's revocation endpoint: given an access
   * token, a refresh token or a one-use code of one of this site's AI-app
   * passes, end its connection as {@link AiAppPasses.end} does. Anything else
   * (an unknown value, an expired token, another kind of credential, a pass
   * another plugin issued or whose audience it registered) changes nothing
   * and answers the same, so the endpoint can answer 200 whatever it was
   * given and reveal nothing.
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

/** How many connections are named at once, at most. */
const MOST_NAMED = 500;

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
  /**
   * The site's configured address (`NEXT_PUBLIC_APP_URL`), or null when it
   * has none. Never a request's Host, nor a host platform's guess.
   */
  siteOrigin: () => string | null;
  /** The audiences each plugin registered at this boot. */
  audiences: () => AiAppAudiences;
  /** The site's AI access setting as it is now, never a kept answer. */
  aiAccess: () => Promise<PluginAiAccess>;
  /** Whether the site lets a person connect AI apps, read at each call. */
  mayConnect: (userId: string) => Promise<boolean>;
}

/**
 * The audience a door at `path` has on a site served at `origin`: the
 * origin in canonical form (`URL` lower-cases the scheme and host and drops
 * a default port) joined to the path, which must already be canonical, so
 * the string the plugin reads back is the one an AI app names and the door
 * is judged by. Throws, naming what to change, for a path that is not.
 */
function doorAudience(path: string, origin: string): string {
  let audience: string | null = null;
  try {
    const site = new URL(origin).origin;
    const joined = new URL(path, site);
    // Canonical only when the URL parser keeps the path exactly as given:
    // it resolves `.` and `..`, keeps a query or fragment apart, and an
    // absolute address or a path without its leading slash comes out
    // different. A trailing slash or an empty segment is refused besides.
    if (
      path.startsWith("/") &&
      !path.endsWith("/") &&
      !path.includes("//") &&
      // Percent-encoding has more than one spelling of one path.
      !path.includes("%") &&
      joined.origin === site &&
      joined.pathname === path &&
      joined.search === "" &&
      joined.hash === ""
    ) {
      audience = `${site}${path}`;
    }
  } catch {
    audience = null;
  }
  if (audience === null || !isAbsoluteAddress(audience)) {
    throw NextlyError.validation({
      errors: [
        {
          path: "audience",
          code: "INVALID",
          message:
            "An AI-app door is registered by its canonical path from the site's root, such as /admin/api/mcp: a leading slash, no trailing slash, no query, fragment, percent-encoding, empty, . or .. segment.",
        },
      ],
      logContext: { reason: "ai-app-door-path-not-canonical" },
    });
  }
  return audience;
}

/** `ctx.auth.aiAppPasses` over the token service. */
export function createAiAppPasses(deps: AiAppPassesDeps): AiAppPasses {
  /** This plugin as the token service judges it, with its audiences as now. */
  const asker = (): AiAppPassAsker => ({
    plugin: deps.plugin,
    audiences: deps.audiences().heldBy(deps.plugin),
  });
  /**
   * What `read` answers, or false when it cannot be read, which the log says:
   * a setting that cannot be read lets nobody through, and ends nothing.
   */
  const readOrRefuse = async (
    setting: string,
    read: () => Promise<boolean>
  ): Promise<boolean> => {
    try {
      return await read();
    } catch (error) {
      getNextlyLogger().warn({
        kind: "ai-access-unreadable",
        message: `An AI app was refused because ${setting} could not be read: ${error instanceof Error ? error.message : String(error)}`,
        plugin: deps.plugin,
      });
      return false;
    }
  };
  const mayConnect = (userId: string): Promise<boolean> =>
    readOrRefuse("who may connect AI apps", () => deps.mayConnect(userId));
  /**
   * Why the site serves this person's AI apps nothing for now, or null: its AI
   * access is off, or it does not let them connect AI apps. Never the reason
   * for what is refused anyway, so asked last.
   */
  const heldBack = async (userId: string): Promise<AiAppPassHold | null> => {
    const on = await readOrRefuse(
      "the site's AI access setting",
      async () => (await deps.aiAccess()).level !== "off"
    );
    if (!on) return "ai-access-off";
    return (await mayConnect(userId)) ? null : "person-not-allowed";
  };
  return Object.freeze<AiAppPasses>({
    registerAudience(path) {
      const origin = deps.siteOrigin();
      // No configured address: the door takes no pass, and nothing fails.
      // The path is still checked, so a bad one is found before the site
      // has an address, not after.
      const audience = doorAudience(path, origin ?? "https://site.invalid");
      if (origin === null) return null;
      deps.audiences().register(deps.plugin, audience);
      return audience;
    },

    async mayConnect(request) {
      const person = await deps.currentSession(request);
      if (person === null) return false;
      try {
        return await deps.mayConnect(person.id);
      } catch (error) {
        throw NextlyError.serviceUnavailable({
          logContext: {
            reason: "who-may-connect-unreadable",
            plugin: deps.plugin,
            error: error instanceof Error ? error.message : String(error),
          },
        });
      }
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
      const held = await heldBack(person.id);
      if (held) return { ok: false, reason: held };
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
        ceiling: input.ceiling,
        // Named by core from the boot's own record, never by the plugin.
        issuedBy: deps.plugin,
      });
    },

    issue(grantCode, input) {
      // Only a code of a pass this plugin issued for one of its audiences, as
      // for `check`.
      return deps
        .credentials()
        .issueAiAppPass(grantCode, input, { ...asker(), heldBack });
    },

    async check(accessToken, { audience }) {
      // Only at a door this plugin serves: another plugin's audience is
      // refused before any token is read, as a token for another door is.
      if (!deps.audiences().owns(deps.plugin, audience)) {
        return { ok: false, reason: "invalid" };
      }
      const verified = await deps
        .credentials()
        .verifyAiAppPass(accessToken, { audience, plugin: deps.plugin });
      if (!verified.ok) return verified;
      const { credential, expiresAt } = verified;
      if (
        credential.purpose !== "ai-app-pass" ||
        credential.connectionId === null ||
        credential.audience === null ||
        credential.clientId === null ||
        credential.ceiling === null
      ) {
        // The AI apps' door accepts no other purpose, and every AI-app pass
        // accepted names its connection and ceiling; anything else is a
        // fault, never a caller.
        throw NextlyError.internal({
          logContext: { reason: "ai-app-pass-without-connection" },
        });
      }
      // The token is good; whether the site serves it for now comes last.
      const held = await heldBack(credential.userId);
      if (held) return { ok: false, reason: held };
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
          ceiling: credential.ceiling,
        },
      };
    },

    rotate(refreshToken, input) {
      // As `issue`: another plugin's refresh token is refused, ending nothing.
      return deps
        .credentials()
        .renewAiAppPass(refreshToken, input, { ...asker(), heldBack });
    },

    async end({ connectionId }) {
      // Only a connection whose pass this plugin issued, for an audience it
      // serves: another plugin's connection changes nothing, as an unknown one does.
      await deps
        .credentials()
        .endAiAppConnection(connectionId, "connection-revoked", asker());
    },

    credentialIds(connectionIds) {
      return deps
        .credentials()
        .credentialsOfAiApps(connectionIds.slice(0, MOST_NAMED), deps.plugin);
    },

    async revoke(token) {
      // As `end`: another plugin's token changes nothing and answers the
      // same, so the revocation endpoint learns nothing from it.
      await deps.credentials().revokeAiAppToken(token, asker());
    },
  });
}
