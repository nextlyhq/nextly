/**
 * The one token service for the credentials the command line and agents
 * hold: CLI sign-ins, agent passes, and AI-app passes. It issues them, renews
 * them, revokes them, and verifies an access token for one door.
 *
 * - A sign-in gets a 15-minute access token and a refresh token. Every
 *   renewal replaces the refresh token; an unused sign-in ends 30 days after
 *   its last renewal, and every sign-in ends 90 days after it was made.
 * - A refresh token presented again after it was replaced revokes the
 *   sign-in and every credential issued from it (its family), since one of
 *   the two holders of that token is not its owner and the site cannot tell
 *   which.
 * - An agent pass is made from a live sign-in, lasts 4 hours and never past
 *   that sign-in, and has no refresh token.
 * - Only hashes of refresh tokens are stored. Access tokens are signed, not
 *   stored; each carries its purpose in its header and its credential's id,
 *   and the verifier reads the credential's row on every call, so a revoked
 *   credential is refused at once rather than when its token runs out.
 * - Each credential carries its person's session epoch from when the
 *   sign-in was made. Deactivating the person, or an administrator setting
 *   their password, raises the epoch on the user row (as it ends the admin's
 *   sessions), and every credential made before is refused from then on;
 *   a renewal that meets one revokes its whole family.
 * - An AI-app pass is issued in two steps for a connection an AI app's door
 *   names. The person's consent records the pass and hands out a one-use
 *   code, which the app exchanges within 10 minutes for a 15-minute access
 *   token and a refresh token. From then on it is renewed as a sign-in is:
 *   replaced on every use, ended 30 days after its last use and 90 days
 *   after the consent. A code or refresh token presented again ends every
 *   credential of the connection. The pass also records the roles the person
 *   held when they consented, and stands only while they hold every one.
 *   It records what the person allowed (its ceiling) and the plugin that
 *   began it: a pass without either is refused, and only that plugin may
 *   exchange, check, renew or end it.
 *
 * Nothing here decides what the caller may do: the door that verifies a
 * token resolves its person and runs every check as that person.
 *
 * @module auth/cli-credentials/service
 */
import { createHash, timingSafeEqual } from "node:crypto";

import { decodeProtectedHeader } from "jose";

import { NextlyError } from "../../errors/nextly-error";
import { getNextlyLogger } from "../../observability/logger";
import { isUniqueViolation } from "../../shared/lib/unique-violation";
import { signAccessTokenWithExpiry } from "../jwt/sign";
import { verifyToken } from "../jwt/verify";

import { aiAppCeilingFrom, type AiAppCeiling } from "./ai-app-ceiling";
import {
  CLI_CREDENTIAL_LIFETIMES,
  doorOf,
  isRenewed,
  purposeOfTokenTyp,
  purposesFor,
  tokenPurposeOf,
  type CliCredentialDoor,
  type CliCredentialPurpose,
} from "./purposes";
import {
  hashRefreshToken,
  mintRefreshToken,
  newCredentialId,
  parseRefreshToken,
  refreshTokenTagHolds,
  type ParsedRefreshToken,
} from "./refresh-token";
import type {
  CliCredentialRevokeReason,
  CliCredentialRow,
  CliCredentialStore,
  EndedCredential,
  StandingFilter,
} from "./store";

/** What a sign-in or a renewal hands the command line. */
export interface CliSignInTokens {
  credentialId: string;
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  /** When the sign-in ends whatever its use: 90 days after it was made. */
  signInEndsAt: Date;
}

/**
 * What an AI-app pass's exchange or renewal hands its door: the access
 * token, the refresh token that replaces the one presented, and when the
 * pass ends whatever its use.
 *
 * @experimental
 */
export interface AiAppPassTokens {
  credentialId: string;
  connectionId: string;
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  /** When the pass ends whatever its use: 90 days after the consent. */
  passEndsAt: Date;
  /**
   * When it ends if it isn't renewed before: 30 days from now, and never past
   * `passEndsAt`.
   */
  unusedEndsAt: Date;
  /** The client the pass was issued to. */
  clientId: string;
  /** What the person allowed, in the door's own words, or null. */
  scope: string | null;
}

/**
 * What a person's consent to an AI-app pass hands its door: the one-use code
 * the app exchanges for its first tokens, and when the code stops working.
 *
 * @experimental
 */
export interface AiAppConsent {
  credentialId: string;
  connectionId: string;
  grantCode: string;
  grantExpiresAt: Date;
}

/** Why a token was refused. Callers answer every reason alike. */
export type CliCredentialRefusal =
  /** Not a token this site issued, or its credential is gone. */
  | "invalid"
  /** Past its end: the access token's, the idle end, or the sign-in's. */
  | "expired"
  /** Its credential, or the sign-in it came from, was revoked. */
  | "revoked"
  /** A refresh token already replaced; the sign-in is now revoked. */
  | "reused"
  /** A credential for another door. */
  | "wrong-door"
  /**
   * The person is inactive, gone, or had their sessions ended (a new
   * password set by an administrator, a deactivation) since it was made,
   * or, for an AI-app pass, no longer holds a role they held at consent.
   */
  | "account";

/** A credential an access token was accepted for. */
export interface VerifiedCliCredential {
  credentialId: string;
  purpose: CliCredentialPurpose;
  userId: string;
  /** The sign-in it descends from: its own id for a sign-in. */
  familyId: string;
  parentId: string | null;
  agentName: string | null;
  machine: string | null;
  /** The AI-app connection an AI-app pass was issued for; null otherwise. */
  connectionId: string | null;
  /** The audience an AI-app pass was consented for; null otherwise. */
  audience: string | null;
  /** The client an AI-app pass was issued to; null otherwise. */
  clientId: string | null;
  /** What the person allowed an AI-app pass, in its door's words; or null. */
  scope: string | null;
  /** What the person allowed an AI-app pass, in core's terms; null otherwise. */
  ceiling: AiAppCeiling | null;
}

/**
 * The plugin asking about an AI-app pass: its boot-time name, and the
 * audiences it registered at this boot. A pass answers to it only when the
 * plugin issued it and holds its audience: the name alone would let a plugin
 * act on a pass for a door it no longer serves, and the audience alone would
 * hand a pass to whichever plugin registers that address next.
 */
export interface AiAppPassAsker {
  plugin: string;
  audiences: readonly string[];
}

/** The plugin asking for tokens, and whether the site serves any for now. */
export interface AiAppTokensAsker extends AiAppPassAsker {
  /**
   * Why the site serves the pass's person nothing for now, or null. Asked at
   * each exchange and renewal, once the code or token has proved good and
   * before it is spent.
   */
  heldBack: (userId: string) => Promise<AiAppPassHold | null>;
}

/** One credential a person holds, as the list of their devices shows it. */
export interface HeldCliCredential {
  credentialId: string;
  purpose: CliCredentialPurpose;
  /** The sign-in a pass came from; null for a sign-in. */
  parentId: string | null;
  agentName: string | null;
  machine: string | null;
  createdAt: Date;
  /** The last renewal for a sign-in; null for a pass, which is not renewed. */
  lastUsedAt: Date | null;
  /** When it ends at the latest, unused or not. */
  endsAt: Date;
}

/** A credential that stands, as a list of several people's shows it. */
export interface StandingCliCredential extends HeldCliCredential {
  /** Whose it is. */
  userId: string;
  /** The sign-in it belongs to: its own id for a sign-in. */
  familyId: string;
}

/** Writes the record of what was ended, inside the end's own transaction. */
export type RecordEnded = NonNullable<
  Parameters<CliCredentialStore["end"]>[1]["record"]
>;

/**
 * Why a site serves an AI-app pass nothing for now, though the pass, its code
 * or its refresh token is good. Not a refusal of what was presented: nothing
 * is spent or ended, the connection stands, and the same code or token works
 * once the reason is gone. A door answers it as "try again later" (503), never
 * as an invalid credential, or the app throws away a token that is still good.
 * Given only once everything else about the token has held, so it says nothing
 * of an unknown, foreign, expired or ended one.
 *
 * @experimental
 */
export type AiAppPassHold =
  /**
   * The site's AI access is off, or cannot be read. The connection stands,
   * and the same code or token works once AI access is back on.
   */
  | "ai-access-off"
  /**
   * The site does not let the pass's person connect AI apps at the moment, or
   * could not tell. The connection stands, and the same code or token works
   * once they may again.
   */
  | "person-not-allowed";

export type CliCredentialResult<T, Held extends string = never> =
  | ({ ok: true } & T)
  | { ok: false; reason: CliCredentialRefusal | Held };

/**
 * The connection a code or refresh token was of, where it is over. Said only
 * to who presented one this site issued, so it tells a guess nothing.
 */
export interface OverAiAppConnection {
  readonly connectionId: string;
  /** The person it acted for. */
  readonly userId: string;
  /** The client the pass was issued to, whichever presented it. */
  readonly clientId: string;
  /** Whether presenting it ended the connection, or it was over before. */
  readonly endedNow: boolean;
}

/** What an AI-app pass's exchange or renewal answers. */
type AiAppTokensResult =
  | ({ ok: true } & AiAppPassTokens)
  | {
      ok: false;
      reason: CliCredentialRefusal | AiAppPassHold;
      over?: OverAiAppConnection;
    };

export interface CliCredentialService {
  /**
   * Make a sign-in for a person on a machine, after they approved it. Refused
   * for a person who is not active.
   */
  signIn(input: {
    userId: string;
    machine: string | null;
    /**
     * The person's session epoch when they approved the sign-in. When
     * given, the sign-in is refused if their sessions have been ended since,
     * which moved it.
     */
    sessionEpoch?: number;
  }): Promise<CliCredentialResult<CliSignInTokens>>;
  /**
   * A person's current session epoch, or null when they are not active: what
   * an approval records, for `signIn` to check.
   */
  sessionEpochOf(userId: string): Promise<number | null>;
  /** Replace a sign-in's refresh token and issue a new access token. */
  renew(refreshToken: string): Promise<CliCredentialResult<CliSignInTokens>>;
  /**
   * Make an agent pass from a live sign-in: the credential `verify` accepted
   * for the person's own sign-in token, never an id a caller names, so only
   * the holder of a sign-in can make passes from it.
   */
  issueAgentPass(input: {
    from: VerifiedCliCredential;
    agentName: string | null;
    machine: string | null;
  }): Promise<
    CliCredentialResult<{
      credentialId: string;
      accessToken: string;
      expiresAt: Date;
    }>
  >;
  /**
   * Accept an access token at a door: a token of a purpose the door takes,
   * signed by this site, whose credential and sign-in still stand.
   */
  verify(
    accessToken: string,
    door: CliCredentialDoor
  ): Promise<CliCredentialResult<{ credential: VerifiedCliCredential }>>;
  /**
   * Accept an AI-app pass's access token at the AI apps' door that serves
   * `audience`: `verify` at that door, and the token must have been signed
   * for that audience, for a pass `plugin` issued. Answers when the token
   * expires too.
   */
  verifyAiAppPass(
    accessToken: string,
    asked: { audience: string; plugin: string }
  ): Promise<
    CliCredentialResult<{ credential: VerifiedCliCredential; expiresAt: Date }>
  >;
  /**
   * The credentials a person holds that still stand, newest first: neither
   * revoked nor ended, made at the person's current session epoch, and, for
   * a pass, made from a sign-in that stands.
   */
  listFor(userId: string): Promise<HeldCliCredential[]>;
  /**
   * One page of what `listFor` lists, newest first, with how many stand in
   * all. Ended credentials are left out by the store's own query, so the
   * cost of a page does not grow with them.
   */
  listPageFor(
    userId: string,
    page: { page: number; limit: number }
  ): Promise<{ items: HeldCliCredential[]; total: number }>;
  /**
   * The command line's credentials that stand, one person's or, with a null
   * `person`, everybody's, newest first, with how many stand in all. Who may
   * see whose is the caller's to decide first.
   */
  standing(
    filter: Omit<StandingFilter, "door" | "now">,
    page: { limit: number; offset: number }
  ): Promise<{ items: StandingCliCredential[]; total: number }>;
  /**
   * End one of a person's credentials now. Ending a sign-in ends every
   * credential issued from it; ending a pass ends that pass. False when the
   * person holds no such credential, so a known id is not enough to end
   * someone else's. `record` commits with the end ({@link
   * CliCredentialService.end}).
   */
  revoke(
    input: { credentialId: string; userId: string },
    reason: CliCredentialRevokeReason,
    record?: RecordEnded
  ): Promise<boolean>;
  /**
   * End these credentials now, whoever holds them, as `revoke` ends one, and
   * answer the ones this call ended. Who may end whose is the caller's to
   * decide first. `record` runs in the end's own transaction with what it
   * ended, so no end commits without its record.
   */
  end(
    ids: readonly string[],
    reason: CliCredentialRevokeReason,
    record?: RecordEnded
  ): Promise<EndedCredential[]>;
  /**
   * A person's consent to an AI-app pass for `connectionId`, the id the
   * AI-app door gave its connection: records the pass, with the roles the
   * person holds now, and hands out the one-use code its door exchanges with
   * {@link CliCredentialService.issueAiAppPass}. Refused for a person who is
   * not active, or whose sessions were ended since `sessionEpoch`, and for a
   * connection that already has a pass, a second consent racing the first
   * included.
   */
  beginAiAppConsent(input: {
    userId: string;
    connectionId: string;
    /** The app's name as its door gives it, for the person's records. */
    appName: string | null;
    /**
     * The resource the pass is for, such as the AI apps' door's address:
     * every access token is signed for it, and only a door serving it
     * accepts one.
     */
    audience: string;
    /**
     * The AI app the code is for: its client id, the redirect address it
     * gave, and its PKCE challenge (S256, 43 base64url characters). The code
     * is exchanged only by that client, naming that address, with the
     * verifier whose SHA-256 is the challenge.
     */
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    /** What the person allowed, in the door's own words, at most 1024 characters. */
    scope: string | null;
    /**
     * What the person allowed, in core's terms. Judged and put in canonical
     * form here, and refused as `invalid` when it is not a ceiling.
     */
    ceiling: AiAppCeiling;
    /**
     * The plugin beginning the pass, by its boot-time name, at most 255 UTF-8
     * bytes: the only one the pass answers to afterwards.
     */
    issuedBy: string;
    /**
     * The session epoch the person's admin session was signed at, read from
     * its verified token. Required, so no caller can found a pass on a
     * session without it: a session cut off on another instance is still
     * admitted for a few seconds, and only its epoch tells.
     */
    sessionEpoch: number;
  }): Promise<CliCredentialResult<AiAppConsent>>;
  /**
   * Exchange an AI-app pass's one-use code for its first access and refresh
   * tokens, by the client it was consented for, naming the same redirect
   * address, with the PKCE verifier of its challenge. A code presented again,
   * or by any other client, address or verifier, ends every credential of its
   * connection, so a wrong redeemer cannot try again.
   */
  issueAiAppPass(
    grantCode: string,
    binding: { codeVerifier: string; clientId: string; redirectUri: string },
    /**
     * The calling plugin: a code for a pass it did not issue, or of an
     * audience it did not register, is refused as unknown, and ends nothing.
     * What it holds back is refused last, spending and ending nothing.
     */
    asker: AiAppTokensAsker
  ): Promise<AiAppTokensResult>;
  /**
   * Replace an AI-app pass's refresh token and issue a new access token, for
   * the client it was issued to. A refresh token presented again, or by
   * another client, ends every credential of its connection.
   */
  renewAiAppPass(
    refreshToken: string,
    binding: { clientId: string },
    /** As for {@link CliCredentialService.issueAiAppPass}. */
    asker: AiAppTokensAsker
  ): Promise<AiAppTokensResult>;
  /**
   * End every credential issued for an AI-app connection now, recording
   * `reason`: from its next call, each is refused. Only a pass the calling
   * plugin issued, consented for an audience it registered: another plugin's
   * connection changes nothing. A pass that names no issuer, which no plugin
   * can use, is ended for the plugin that holds its audience.
   */
  endAiAppConnection(
    connectionId: string,
    reason: CliCredentialRevokeReason,
    asker: AiAppPassAsker
  ): Promise<void>;
  /**
   * End the connection of an AI-app pass by one of its own tokens: an access
   * token, a refresh token or its one-use code, one this site issued for a
   * pass {@link CliCredentialService.endAiAppConnection} would end for the
   * calling plugin. Any other value, an expired token, one of another purpose
   * or another plugin's pass changes nothing and answers the same, so a caller
   * learns nothing from it.
   */
  revokeAiAppToken(token: string, asker: AiAppPassAsker): Promise<void>;
  /** End every credential a person holds, sign-ins and passes alike. */
  revokeAllFor(
    userId: string,
    reason: CliCredentialRevokeReason
  ): Promise<void>;
}

export interface CliCredentialServiceDeps {
  store: CliCredentialStore;
  /** The site's signing secret, `NEXTLY_SECRET`. */
  secret: string;
}

/** The purpose an access token's header names, or null for any other. */
function purposeOfHeader(token: string): CliCredentialPurpose | null {
  try {
    return purposeOfTokenTyp(decodeProtectedHeader(token).typ);
  } catch {
    return null;
  }
}

type Refused = { ok: false; reason: CliCredentialRefusal };

/** A refused refresh token, and whether presenting it ended its sign-in. */
interface StaleToken {
  readonly reason: "reused" | "revoked" | "invalid";
  readonly endedNow: boolean;
}

function refused(reason: CliCredentialRefusal): Refused {
  return { ok: false, reason };
}

/**
 * Why a sign-in can no longer be renewed or make a pass, or null while it
 * stands: revoked, past its 90-day end, or unused past its idle end.
 */
function signInRefusal(
  row: CliCredentialRow,
  now: number
): CliCredentialRefusal | null {
  if (row.revokedAt !== null) return "revoked";
  if (now >= row.endsAt || now >= (row.idleEndsAt ?? row.endsAt)) {
    return "expired";
  }
  return null;
}

/** A credential as a person's list shows it. */
function heldOf(row: CliCredentialRow): HeldCliCredential {
  return {
    credentialId: row.id,
    purpose: row.purpose,
    parentId: row.parentId,
    agentName: row.agentName,
    machine: row.machine,
    createdAt: new Date(row.createdAt),
    lastUsedAt: row.lastUsedAt === null ? null : new Date(row.lastUsedAt),
    endsAt: new Date(row.endsAt),
  };
}

/** What an access token claims, once its signature and purpose hold. */
interface AccessClaims {
  purpose: CliCredentialPurpose;
  sub: string;
  cid: string;
  /** The audience the token was signed for, as its `aud` claim holds it. */
  aud: unknown;
  /** When it expires, from its `exp` claim. */
  expiresAt: Date;
}

/**
 * Read an access token presented at a door: its header must name a purpose
 * the door takes, which refuses a token for another door before any row is
 * read, and it must verify as that purpose under the site's secret.
 */
async function readAccessToken(
  token: string,
  door: CliCredentialDoor,
  secret: string
): Promise<AccessClaims | Refused> {
  const purpose = purposeOfHeader(token);
  if (!purpose) return refused("invalid");
  if (!purposesFor(door).includes(purpose)) return refused("wrong-door");
  const verified = await verifyToken(token, secret, tokenPurposeOf(purpose));
  if (!verified.valid) {
    return refused(verified.reason === "expired" ? "expired" : "invalid");
  }
  const { sub, cid, exp, aud } = verified.payload;
  if (
    typeof sub !== "string" ||
    typeof cid !== "string" ||
    typeof exp !== "number"
  ) {
    return refused("invalid");
  }
  return { purpose, sub, cid, aud, expiresAt: new Date(exp * 1000) };
}

/**
 * Why an AI-app pass is refused to `plugin`, or null when it answers to it:
 * only to the plugin that issued it, by the name on its row, and only a pass
 * that records what its person allowed. A row naming no issuer answers to
 * nobody, and one with no ceiling says nothing of what the app may do, so
 * neither is guessed at. Refused as invalid, ending nothing: another plugin
 * must not be able to end a pass by asking about it.
 */
function issuerRefusal(
  row: CliCredentialRow,
  plugin: string
): CliCredentialRefusal | null {
  return row.issuedBy !== null &&
    row.issuedBy === plugin &&
    row.ceiling !== null
    ? null
    : "invalid";
}

/**
 * Why an access token is refused to the door asking about it, or null when it
 * is the one: an AI-app pass is accepted only by a door that names the
 * audience its pass was consented for, signed into the token's `aud` and kept
 * on its row, and only for the plugin that issued it ({@link issuerRefusal}).
 * A token with no audience, another audience, or asked about with none is
 * refused as invalid, saying nothing more. Every other purpose has no
 * audience and is not asked.
 */
function doorRefusal(
  row: CliCredentialRow,
  claims: AccessClaims,
  asked: { audience: string; plugin: string } | undefined
): CliCredentialRefusal | null {
  if (row.purpose !== "ai-app-pass") return null;
  return asked !== undefined &&
    typeof claims.aud === "string" &&
    claims.aud === asked.audience &&
    row.audience === asked.audience
    ? issuerRefusal(row, asked.plugin)
    : "invalid";
}

/**
 * Why a credential's row refuses what its token claims at a door, or null
 * when it stands. The row decides, not the token: its purpose, person and
 * door must be the token's, and it must be neither revoked nor ended.
 */
function rowRefusal(
  row: CliCredentialRow | null,
  claims: AccessClaims,
  door: CliCredentialDoor,
  now: number
): CliCredentialRefusal | null {
  if (!row || row.purpose !== claims.purpose || row.userId !== claims.sub) {
    return "invalid";
  }
  if (row.door !== door) return "wrong-door";
  if (row.revokedAt !== null) return "revoked";
  if (now >= row.endsAt) return "expired";
  return null;
}

/**
 * Whether a presented refresh token is the one whose hash the row holds,
 * compared in constant time like the tag.
 */
function holdsHashOf(row: CliCredentialRow, refreshToken: string): boolean {
  if (row.refreshTokenHash === null) return false;
  const stored = Buffer.from(row.refreshTokenHash);
  const presented = Buffer.from(hashRefreshToken(refreshToken));
  return (
    stored.length === presented.length && timingSafeEqual(stored, presented)
  );
}

/**
 * What a door learns of an accepted credential: who, through what, never a
 * hash. The one mapping from a stored row: the approval page reads a held
 * request's credential through it too, so the two never answer differently.
 */
export function verifiedOf(row: CliCredentialRow): VerifiedCliCredential {
  return {
    credentialId: row.id,
    purpose: row.purpose,
    userId: row.userId,
    familyId: row.familyId,
    parentId: row.parentId,
    agentName: row.agentName,
    machine: row.machine,
    connectionId: row.connectionId,
    audience: row.audience,
    clientId: row.clientId,
    scope: row.scope,
    ceiling: row.ceiling,
  };
}

/**
 * What every credential renewed alongside `row` shares, ended together when
 * one of its tokens is presented twice: a sign-in's family, or every
 * credential of an AI-app pass's connection.
 */
function familyOf(
  row: CliCredentialRow
): { familyId: string } | { connectionId: string } {
  return row.purpose === "ai-app-pass" && row.connectionId !== null
    ? { connectionId: row.connectionId }
    : { familyId: row.familyId };
}

/**
 * A pass stands only while its sign-in does, whatever its own row says: a
 * revocation of the family that raced the pass's making still ends it.
 */
async function familyRefusal(
  store: CredentialStandingStore,
  row: CliCredentialRow
): Promise<CliCredentialRefusal | null> {
  if (row.familyId === row.id) return null;
  const [root] = await store.find([row.familyId]);
  return !root || root.revokedAt !== null ? "revoked" : null;
}

/**
 * Whether the person a credential belongs to may still use it: active, and
 * at the session epoch the credential was made at. Read from the user row
 * on every call, as the admin's sessions are judged.
 */
async function accountRefusal(
  store: CredentialStandingStore,
  row: CliCredentialRow
): Promise<CliCredentialRefusal | null> {
  const standing = await store.standingOf(row.userId);
  return standing?.isActive === true &&
    standing.sessionEpoch === row.sessionEpoch
    ? null
    : "account";
}

/**
 * Whether an AI-app pass's person still holds every role they held when
 * they consented, read from their assignments in force on every call: a
 * role removed, or one whose assignment has lapsed, ends the connection,
 * so a later reassignment brings none of it back.
 */
async function roleRefusal(
  store: CredentialStandingStore,
  row: CliCredentialRow
): Promise<CliCredentialRefusal | null> {
  if (row.purpose !== "ai-app-pass") return null;
  const held = new Set(await store.rolesInForce(row.userId));
  if ((row.allowedByRoles ?? []).every(role => held.has(role))) return null;
  await store.revoke(familyOf(row), Date.now(), "role-lost");
  return "account";
}

/** What judging a stored credential's standing reads, and ends it by. */
export type CredentialStandingStore = Pick<
  CliCredentialStore,
  "find" | "standingOf" | "rolesInForce" | "revoke"
>;

/**
 * Why a credential whose own row holds is refused for what it rests on: the
 * sign-in it came from, its person's account, or a role they held at
 * consent. The one rule for a token presented at a door and for a credential
 * asked about by its id ({@link credentialRefusal}).
 */
async function restsOnRefusal(
  store: CredentialStandingStore,
  row: CliCredentialRow
): Promise<CliCredentialRefusal | null> {
  return (
    (await familyRefusal(store, row)) ??
    (await accountRefusal(store, row)) ??
    (await roleRefusal(store, row))
  );
}

/**
 * Why the credential `asked` names no longer stands, or null while it does:
 * for work that goes on after the call that presented its token, and holds
 * only its id. Judged as a door judges the token (revoked, ended, its
 * sign-in, its person, their roles), and past its idle end too, which a door
 * meets as a token that could not be renewed. A read that fails throws: it is
 * no answer either way.
 */
export async function credentialRefusal(
  store: CredentialStandingStore,
  asked: { id: string; purpose: CliCredentialPurpose; userId: string },
  now: number
): Promise<CliCredentialRefusal | null> {
  const [row] = await store.find([asked.id]);
  if (
    row === undefined ||
    row.purpose !== asked.purpose ||
    row.userId !== asked.userId
  ) {
    return "invalid";
  }
  return (
    signInRefusal(row, now) ??
    // A pass that says nothing of what its person allowed, or of the plugin
    // that issued it, is refused at every door.
    (row.purpose === "ai-app-pass"
      ? issuerRefusal(row, row.issuedBy ?? "")
      : null) ??
    (await restsOnRefusal(store, row))
  );
}

/**
 * What a credential that is no AI-app pass stores in the columns only a pass
 * uses: nothing.
 */
const WITHOUT_AI_APP = {
  connectionId: null,
  allowedByRoles: null,
  audience: null,
  clientId: null,
  redirectUri: null,
  codeChallenge: null,
  scope: null,
  ceiling: null,
  issuedBy: null,
} as const satisfies Partial<CliCredentialRow>;

/** The longest connection id an AI-app door may give, as the column holds it. */
const CONNECTION_ID_MAX = 64;

/** An app name as a pass records it: trimmed, at most this long, or none. */
const APP_NAME_MAX = 200;

/** The longest audience an AI-app pass may be consented for, as its column holds it. */
const AUDIENCE_MAX = 512;

/** The longest client id an AI-app pass may be issued to, as its column holds it. */
const CLIENT_ID_MAX = 512;

/** The longest redirect address an AI-app consent may name. */
const REDIRECT_URI_MAX = 2048;

/** The longest scope an AI-app pass may keep, as its column holds it. */
const SCOPE_MAX = 1024;

/** The longest plugin name an AI-app pass records, as its column holds it. */
const ISSUED_BY_MAX = 255;

/** A PKCE S256 challenge: the base64url SHA-256 of a verifier, 43 characters. */
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/** A PKCE verifier (RFC 7636): 43 to 128 unreserved characters. */
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

/** A text value given at consent: a string of 1 to `max` characters. */
function isBoundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value !== "" && value.length <= max;
}

/**
 * A value for a column kept as bytes on MySQL (the connection id, the audience
 * and the issuing plugin): a string of 1 to `max` UTF-8 bytes. MySQL's
 * `varbinary` counts bytes where the other dialects count characters, so the
 * limit counts bytes on every database, and a value accepted on one is
 * accepted on all.
 */
export function fitsByteColumn(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value !== "" &&
    Buffer.byteLength(value, "utf8") <= max
  );
}

/**
 * Whether what a door gives at consent is what an AI-app pass's columns hold:
 * each text value within its column, an S256 challenge, and a scope that is
 * absent or fits.
 */
function consentFitsColumns(input: {
  connectionId: unknown;
  audience: unknown;
  clientId: unknown;
  redirectUri: unknown;
  codeChallenge: unknown;
  scope: unknown;
}): boolean {
  return (
    fitsByteColumn(input.connectionId, CONNECTION_ID_MAX) &&
    fitsByteColumn(input.audience, AUDIENCE_MAX) &&
    isBoundedText(input.clientId, CLIENT_ID_MAX) &&
    isBoundedText(input.redirectUri, REDIRECT_URI_MAX) &&
    typeof input.codeChallenge === "string" &&
    CODE_CHALLENGE.test(input.codeChallenge) &&
    (input.scope === null || isBoundedText(input.scope, SCOPE_MAX))
  );
}

/**
 * Whether a presented PKCE verifier is the one the stored challenge was made
 * from: base64url(SHA-256(verifier)), compared in constant time. A verifier
 * of the wrong shape is not.
 */
function verifierMatches(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !CODE_VERIFIER.test(verifier)) {
    return false;
  }
  const computed = Buffer.from(
    createHash("sha256").update(verifier).digest("base64url")
  );
  const stored = Buffer.from(challenge);
  return computed.length === stored.length && timingSafeEqual(computed, stored);
}

/**
 * Whether what an exchange or a renewal presents is bound to the pass: the
 * client it was issued to, and for the exchange the same redirect address
 * and the verifier of its challenge.
 */
function bindingHolds(
  row: CliCredentialRow,
  phase: "grant" | "refresh",
  binding: { codeVerifier?: unknown; clientId?: unknown; redirectUri?: unknown }
): boolean {
  if (row.clientId === null || binding.clientId !== row.clientId) return false;
  if (phase === "refresh") return true;
  return (
    row.redirectUri !== null &&
    binding.redirectUri === row.redirectUri &&
    row.codeChallenge !== null &&
    verifierMatches(binding.codeVerifier, row.codeChallenge)
  );
}

/** The service over a store and the site's secret. */
export function createCliCredentialService(
  deps: CliCredentialServiceDeps
): CliCredentialService {
  const { store, secret } = deps;
  if (!secret) {
    // Without a secret every token would be signed with an empty key.
    throw NextlyError.internal({
      logContext: { reason: "cli-credentials-without-secret" },
    });
  }
  const lifetimes = CLI_CREDENTIAL_LIFETIMES;

  async function accessTokenFor(
    row: Pick<
      CliCredentialRow,
      "id" | "userId" | "purpose" | "endsAt" | "audience"
    >
  ): Promise<{ token: string; expiresAt: Date }> {
    // A sign-in's or an AI-app pass's token lasts 15 minutes and is renewed
    // with its refresh token. An agent pass has no refresh token, so its
    // token is the pass and runs to the pass's end. None is ever valid past
    // the credential's end.
    const ttlSeconds = isRenewed(row.purpose)
      ? lifetimes.accessTokenSeconds
      : Math.max(0, Math.ceil((row.endsAt - Date.now()) / 1000));
    return signAccessTokenWithExpiry(
      // An AI-app pass's token names the audience it was consented for, as
      // its `aud` claim; no other purpose has one.
      {
        sub: row.userId,
        cid: row.id,
        ...(row.audience === null ? {} : { aud: row.audience }),
      },
      secret,
      ttlSeconds,
      tokenPurposeOf(row.purpose),
      row.endsAt
    );
  }

  async function findOne(id: string): Promise<CliCredentialRow | null> {
    const [row] = await store.find([id]);
    return row ?? null;
  }

  /**
   * A refresh token that is not the sign-in's current one. One this site
   * issued at an earlier generation was replaced, and its return means two
   * holders: end the sign-in and everything issued from it. Anything else is
   * refused and changes nothing.
   */
  async function staleToken(
    row: CliCredentialRow,
    parsed: ParsedRefreshToken
  ): Promise<StaleToken> {
    if (
      parsed.generation < row.refreshGeneration &&
      refreshTokenTagHolds(secret, parsed)
    ) {
      return tokenReused(row, Date.now());
    }
    return { reason: "invalid", endedNow: false };
  }

  /** End the sign-in of a refresh token that two hold. */
  async function tokenReused(
    row: CliCredentialRow,
    now: number
  ): Promise<StaleToken> {
    const ended = await store.revoke(familyOf(row), now, "refresh-reused");
    return { reason: "reused", endedNow: ended > 0 };
  }

  /** When a sign-in or pass renewed at `now` ends if it isn't renewed again. */
  const unusedEnd = (row: CliCredentialRow, now: number): number =>
    Math.min(now + lifetimes.signInIdleMs, row.endsAt);

  /** Replace a standing sign-in's refresh token, and sign a new access token. */
  async function rotate(
    row: CliCredentialRow,
    now: number
  ): Promise<({ ok: true } & CliSignInTokens) | ({ ok: false } & StaleToken)> {
    const replacement = mintRefreshToken(
      secret,
      row.id,
      row.refreshGeneration + 1,
      row.purpose === "ai-app-pass" ? "ai-app-pass" : "cli-sign-in"
    );
    const moved = await store.rotate({
      id: row.id,
      fromGeneration: row.refreshGeneration,
      refreshTokenHash: hashRefreshToken(replacement),
      usedAt: now,
      idleEndsAt: unusedEnd(row, now),
    });
    if (!moved) {
      // The sign-in was revoked between the read and the write: refused as
      // revoked. Otherwise another renewal spent this token meanwhile, so it
      // was presented twice: the same answer as a replay.
      const after = await findOne(row.id);
      if (!after || after.revokedAt !== null) {
        return { ok: false, reason: "revoked", endedNow: false };
      }
      return { ok: false, ...(await tokenReused(row, now)) };
    }
    const access = await accessTokenFor(row);
    return {
      ok: true,
      credentialId: row.id,
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: replacement,
      signInEndsAt: new Date(row.endsAt),
    };
  }

  /**
   * Accept an access token at a door, and for an AI-app pass at the audience
   * it serves, asked by the plugin serving it: a token of a purpose the door
   * takes, signed by this site, whose credential and sign-in or connection still stand.
   */
  async function verifyAt(
    accessToken: string,
    door: CliCredentialDoor,
    asked: { audience: string; plugin: string } | undefined
  ): Promise<
    CliCredentialResult<{ credential: VerifiedCliCredential; expiresAt: Date }>
  > {
    const claims = await readAccessToken(accessToken, door, secret);
    if ("ok" in claims) return claims;
    const row = await findOne(claims.cid);
    if (!row) return refused("invalid");
    const refusal =
      rowRefusal(row, claims, door, Date.now()) ??
      doorRefusal(row, claims, asked) ??
      (await restsOnRefusal(store, row));
    return refusal
      ? refused(refusal)
      : {
          ok: true,
          credential: verifiedOf(row),
          expiresAt: claims.expiresAt,
        };
  }

  /**
   * The AI-app pass an own token belongs to, or null for any value that is
   * not one this site issued: an access token that verifies as an AI-app
   * pass's and names its row's person, or a code or refresh token of the
   * pass's shape whose hash is the row's or whose tag is the site's own, so a
   * made-up token carrying a known id ends nothing.
   */
  async function passOfOwnToken(
    token: string
  ): Promise<CliCredentialRow | null> {
    const parsed = parseRefreshToken(token, "ai-app-pass");
    if (parsed) {
      const row = await findOne(parsed.credentialId);
      if (row?.purpose !== "ai-app-pass") return null;
      return holdsHashOf(row, token) || refreshTokenTagHolds(secret, parsed)
        ? row
        : null;
    }
    const claims = await readAccessToken(token, "ai-app", secret);
    if ("ok" in claims) return null;
    const row = await findOne(claims.cid);
    return row?.purpose === "ai-app-pass" && row.userId === claims.sub
      ? row
      : null;
  }

  /**
   * End a connection for the plugin asking: only a pass it issued, or one
   * naming no issuer, for an audience it registered. Also on a database not
   * yet migrated, whose passes name none.
   */
  async function endConnectionFor(
    asker: AiAppPassAsker,
    connectionId: string,
    reason: CliCredentialRevokeReason
  ): Promise<void> {
    // A plugin that registered no audience holds no connection.
    if (asker.audiences.length === 0) return;
    // In the one write: a row for another audience, or issued by another
    // plugin, is never matched, so there is no read to race.
    await store.revoke(
      {
        connectionId,
        audienceIn: asker.audiences,
        issuedBy: asker.plugin,
      },
      Date.now(),
      reason
    );
  }

  /**
   * Exchange an AI-app pass's one-use code (`grant`, generation 0) or renew
   * it with its refresh token (`refresh`, a later generation). Each takes only
   * its own: a code is not a refresh token, nor the other way round. Either
   * presented again after it was spent ends the whole connection.
   */
  async function renewAiApp(
    token: string,
    phase: "grant" | "refresh",
    binding: {
      codeVerifier?: unknown;
      clientId?: unknown;
      redirectUri?: unknown;
    },
    asker: AiAppTokensAsker
  ): Promise<AiAppTokensResult> {
    const parsed =
      typeof token === "string"
        ? parseRefreshToken(token, "ai-app-pass")
        : null;
    const row = parsed ? await findOne(parsed.credentialId) : null;
    if (
      !parsed ||
      !row ||
      row.purpose !== "ai-app-pass" ||
      row.connectionId === null ||
      row.clientId === null
    ) {
      return refused("invalid");
    }
    // Only for a pass the calling plugin issued, of an audience it
    // registered, checked before anything that ends a connection: another
    // plugin holding this code or token is answered as for an unknown one, so
    // it can neither use another door's pass nor end it by presenting it
    // wrongly.
    if (row.audience === null || !asker.audiences.includes(row.audience)) {
      return refused("invalid");
    }
    const issuer = issuerRefusal(row, asker.plugin);
    if (issuer) return refused(issuer);
    const connectionId = row.connectionId;
    const clientId = row.clientId;
    /** Refused, and its connection is over: said to who held a token of it. */
    const over = (
      reason: CliCredentialRefusal,
      endedNow: boolean
    ): AiAppTokensResult => ({
      ok: false,
      reason,
      over: { connectionId, userId: row.userId, clientId, endedNow },
    });
    if (!holdsHashOf(row, token)) {
      const stale = await staleToken(row, parsed);
      return stale.reason === "invalid"
        ? refused("invalid")
        : over(stale.reason, stale.endedNow);
    }
    if ((parsed.generation === 0) !== (phase === "grant")) {
      return refused("invalid");
    }
    if (!bindingHolds(row, phase, binding ?? {})) {
      // The code or token is genuine but its redeemer is not the client it
      // was issued to, at its address, with its verifier: one of the two
      // holders is not the app, so the connection ends, as for a token
      // presented twice, and a wrong redeemer cannot try again.
      const ended = await store.revoke(
        familyOf(row),
        Date.now(),
        "binding-mismatch"
      );
      return over("invalid", ended > 0);
    }
    const now = Date.now();
    const standing = signInRefusal(row, now);
    if (standing) return over(standing, false);
    if (await accountRefusal(store, row)) {
      // The person's sessions were ended since the consent: the connection
      // ends too, so a reactivation brings none of it back.
      const ended = await store.revoke(familyOf(row), now, "account-ended");
      return over("account", ended > 0);
    }
    // Which ends the connection itself, where a role is lost.
    const roles = await roleRefusal(store, row);
    if (roles) return over(roles, true);
    // Last of all, so only a good code or token learns of it, and before the
    // write that spends it: the same one works once the hold is gone.
    const held = await asker.heldBack(row.userId);
    if (held) return { ok: false, reason: held };
    const rotated = await rotate(row, now);
    if (!rotated.ok) return over(rotated.reason, rotated.endedNow);
    return {
      ok: true,
      credentialId: row.id,
      connectionId,
      accessToken: rotated.accessToken,
      accessTokenExpiresAt: rotated.accessTokenExpiresAt,
      refreshToken: rotated.refreshToken,
      passEndsAt: new Date(row.endsAt),
      unusedEndsAt: new Date(unusedEnd(row, now)),
      clientId,
      scope: row.scope,
    };
  }

  return {
    async signIn({ userId, machine, sessionEpoch }) {
      const account = await store.standingOf(userId);
      if (account?.isActive !== true) return refused("account");
      if (sessionEpoch !== undefined && sessionEpoch !== account.sessionEpoch) {
        return refused("account");
      }
      const now = Date.now();
      const id = newCredentialId();
      const refreshToken = mintRefreshToken(secret, id, 0);
      const row: CliCredentialRow = {
        id,
        purpose: "cli-sign-in",
        userId,
        familyId: id,
        parentId: null,
        agentName: null,
        door: doorOf("cli-sign-in"),
        machine,
        refreshTokenHash: hashRefreshToken(refreshToken),
        refreshGeneration: 0,
        sessionEpoch: account.sessionEpoch,
        createdAt: now,
        lastUsedAt: now,
        endsAt: now + lifetimes.signInAbsoluteMs,
        idleEndsAt: Math.min(
          now + lifetimes.signInIdleMs,
          now + lifetimes.signInAbsoluteMs
        ),
        revokedAt: null,
        revokedReason: null,
        ...WITHOUT_AI_APP,
      };
      await store.insert(row);
      const access = await accessTokenFor(row);
      return {
        ok: true,
        credentialId: id,
        accessToken: access.token,
        accessTokenExpiresAt: access.expiresAt,
        refreshToken,
        signInEndsAt: new Date(row.endsAt),
      };
    },

    async renew(refreshToken) {
      const parsed = parseRefreshToken(refreshToken);
      const row = parsed ? await findOne(parsed.credentialId) : null;
      if (!parsed || !row || row.purpose !== "cli-sign-in") {
        return refused("invalid");
      }
      if (!holdsHashOf(row, refreshToken)) {
        return refused((await staleToken(row, parsed)).reason);
      }
      const now = Date.now();
      const standing = signInRefusal(row, now);
      if (standing) return refused(standing);
      if (await accountRefusal(store, row)) {
        // The person's sessions were ended since this sign-in was made: it
        // and everything from it end too, so a reactivation brings none back.
        await store.revoke({ familyId: row.familyId }, now, "account-ended");
        return refused("account");
      }
      const rotated = await rotate(row, now);
      return rotated.ok ? rotated : refused(rotated.reason);
    },

    async issueAgentPass({ from, agentName, machine }) {
      if (from.purpose !== "cli-sign-in") return refused("invalid");
      const signIn = await findOne(from.credentialId);
      if (
        !signIn ||
        signIn.purpose !== "cli-sign-in" ||
        signIn.userId !== from.userId
      ) {
        return refused("invalid");
      }
      const now = Date.now();
      const standing = signInRefusal(signIn, now);
      if (standing) return refused(standing);
      if (await accountRefusal(store, signIn)) return refused("account");
      const id = newCredentialId();
      const row: CliCredentialRow = {
        id,
        purpose: "agent-pass",
        userId: signIn.userId,
        familyId: signIn.familyId,
        parentId: signIn.id,
        agentName,
        door: doorOf("agent-pass"),
        machine,
        refreshTokenHash: null,
        refreshGeneration: 0,
        sessionEpoch: signIn.sessionEpoch,
        createdAt: now,
        lastUsedAt: null,
        idleEndsAt: null,
        // Never past the sign-in's end, nor past the moment it would end
        // unused: a pass outlives neither.
        endsAt: Math.min(
          now + lifetimes.agentPassMs,
          signIn.endsAt,
          signIn.idleEndsAt ?? signIn.endsAt
        ),
        revokedAt: null,
        revokedReason: null,
        ...WITHOUT_AI_APP,
      };
      await store.insert(row);
      const access = await accessTokenFor(row);
      return {
        ok: true,
        credentialId: id,
        accessToken: access.token,
        expiresAt: access.expiresAt,
      };
    },

    async verify(accessToken, door) {
      const verified = await verifyAt(accessToken, door, undefined);
      return verified.ok
        ? { ok: true, credential: verified.credential }
        : verified;
    },

    verifyAiAppPass(accessToken, asked) {
      return verifyAt(accessToken, "ai-app", asked);
    },

    async listFor(userId) {
      const now = Date.now();
      const account = await store.standingOf(userId);
      if (account?.isActive !== true) return [];
      // Only what was made at the person's current epoch: anything older
      // was ended with their sessions, whether or not a call has met it yet.
      // The command line's own credentials only: an AI-app pass is its
      // door's to list.
      const rows = (await store.findUnrevokedFor(userId)).filter(
        row =>
          row.sessionEpoch === account.sessionEpoch &&
          doorOf(row.purpose) === "command"
      );
      // A sign-in stands while it can still be renewed; a pass while it has
      // not ended and its sign-in stands, so a pass whose sign-in was
      // revoked is not listed even if its own row was missed.
      const standing = new Set(
        rows
          .filter(
            row => row.purpose !== "agent-pass" && !signInRefusal(row, now)
          )
          .map(row => row.id)
      );
      return rows
        .filter(row =>
          row.purpose === "agent-pass"
            ? now < row.endsAt && standing.has(row.familyId)
            : standing.has(row.id)
        )
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(heldOf);
    },

    async listPageFor(userId, { page, limit }) {
      const { rows, total } = await store.findStanding(
        // The command line's own credentials only: an AI-app pass is its
        // door's to list.
        { person: userId, door: "command", now: Date.now() },
        { limit, offset: (page - 1) * limit }
      );
      return { items: rows.map(heldOf), total };
    },

    async standing(filter, page) {
      const { rows, total } = await store.findStanding(
        { ...filter, door: "command", now: Date.now() },
        page
      );
      return {
        items: rows.map(row => ({
          ...heldOf(row),
          userId: row.userId,
          familyId: row.familyId,
        })),
        total,
      };
    },

    async revoke({ credentialId, userId }, reason, record) {
      const row = await findOne(credentialId);
      if (!row || row.userId !== userId) return false;
      await store.end([row.id], { at: Date.now(), reason, record });
      return true;
    },

    async end(ids, reason, record) {
      return store.end(ids, { at: Date.now(), reason, record });
    },

    async sessionEpochOf(userId) {
      const account = await store.standingOf(userId);
      return account?.isActive === true ? account.sessionEpoch : null;
    },

    async revokeAllFor(userId, reason) {
      await store.revoke({ userId }, Date.now(), reason);
    },

    async beginAiAppConsent({
      userId,
      connectionId,
      appName,
      audience,
      clientId,
      redirectUri,
      codeChallenge,
      scope,
      ceiling,
      issuedBy,
      sessionEpoch,
    }) {
      if (!fitsByteColumn(issuedBy, ISSUED_BY_MAX)) {
        // Refused like any other consent, so the app learns nothing; the log
        // tells the site's owner why this plugin can never connect one.
        getNextlyLogger().warn({
          kind: "ai-app-plugin-name-too-long",
          message: `An AI app cannot be connected through a plugin whose name is longer than ${ISSUED_BY_MAX} bytes.`,
          plugin: issuedBy,
        });
        return refused("invalid");
      }
      const allowed = aiAppCeilingFrom(ceiling);
      if (
        allowed === null ||
        !consentFitsColumns({
          connectionId,
          audience,
          clientId,
          redirectUri,
          codeChallenge,
          scope,
        })
      ) {
        return refused("invalid");
      }
      const account = await store.standingOf(userId);
      if (account?.isActive !== true) return refused("account");
      // The session the consent came from must still be the person's: one
      // ended since, on this instance or another, founds no pass.
      if (
        typeof sessionEpoch !== "number" ||
        sessionEpoch !== account.sessionEpoch
      ) {
        return refused("account");
      }
      // One pass per connection: a connection id already used, by anyone,
      // is never bound to a second pass, so a door cannot move a connection
      // onto another person's consent or revive an ended one. Read first for
      // the usual answer; the column's unique index decides a race.
      if ((await store.findForConnection(connectionId)).length > 0) {
        return refused("invalid");
      }
      const roles = [...new Set(await store.rolesInForce(userId))].sort();
      const now = Date.now();
      const id = newCredentialId();
      const grantCode = mintRefreshToken(secret, id, 0, "ai-app-pass");
      const name = appName?.trim().slice(0, APP_NAME_MAX) ?? "";
      const endsAt = now + lifetimes.signInAbsoluteMs;
      const row: CliCredentialRow = {
        id,
        purpose: "ai-app-pass",
        userId,
        familyId: id,
        parentId: null,
        agentName: name === "" ? null : name,
        door: doorOf("ai-app-pass"),
        machine: null,
        // Generation 0 is the one-use code; its exchange moves the row to
        // generation 1 and the first refresh token.
        refreshTokenHash: hashRefreshToken(grantCode),
        refreshGeneration: 0,
        sessionEpoch: account.sessionEpoch,
        createdAt: now,
        lastUsedAt: null,
        idleEndsAt: Math.min(now + lifetimes.aiAppGrantMs, endsAt),
        endsAt,
        revokedAt: null,
        revokedReason: null,
        connectionId,
        allowedByRoles: roles,
        audience,
        clientId,
        redirectUri,
        codeChallenge,
        scope,
        ceiling: allowed,
        issuedBy,
      };
      try {
        await store.insert(row);
      } catch (error) {
        // Another consent for the same connection got there between the
        // read above and this write: the unique index refused this one, and
        // it is answered as the read would have answered it, not as a fault.
        if (isUniqueViolation(error)) return refused("invalid");
        throw error;
      }
      return {
        ok: true,
        credentialId: id,
        connectionId,
        grantCode,
        grantExpiresAt: new Date(row.idleEndsAt ?? endsAt),
      };
    },

    async issueAiAppPass(grantCode, binding, asker) {
      return renewAiApp(grantCode, "grant", binding, asker);
    },

    async renewAiAppPass(refreshToken, binding, asker) {
      return renewAiApp(refreshToken, "refresh", binding, asker);
    },

    async endAiAppConnection(connectionId, reason, asker) {
      if (typeof connectionId !== "string" || connectionId === "") return;
      await endConnectionFor(asker, connectionId, reason);
    },

    async revokeAiAppToken(token, asker) {
      if (typeof token !== "string") return;
      const pass = await passOfOwnToken(token);
      if (pass === null || pass.connectionId === null) return;
      await endConnectionFor(asker, pass.connectionId, "connection-revoked");
    },
  };
}
