/**
 * The refresh token of a CLI sign-in or an AI-app pass: how one is made, read
 * back, and stored.
 *
 * A token reads `<prefix><credential id>.<generation>.<random>.<tag>`:
 *
 * - the prefix says what it is for: `nxcli_` for a CLI sign-in, `nxapp_` for
 *   an AI-app pass. A token of one kind is never read as the other's;
 * - the credential id finds the credential's row by its key, so the row needs
 *   no index over hashes;
 * - the generation is the count of replacements the token was issued at. The
 *   row keeps the current one, so a token from an earlier generation is one
 *   that was already replaced. An AI-app pass's generation 0 is the one-use
 *   code its consent hands out, exchanged for its first refresh token;
 * - the random part, 32 bytes, is what makes the token unguessable;
 * - the tag is an HMAC of the three parts under a key derived from the site's
 *   secret, a different key for each kind. It is what lets the site tell a
 *   replaced token presented again from a made-up one carrying a known id:
 *   only the first may revoke the credential, or anyone who learned a
 *   credential's id (the activity log shows them) could sign its holder out.
 *
 * The row stores only the SHA-256 of the whole token. The current token is
 * matched by that hash; the tag is read only for a token that does not
 * match. After the site's secret changes, earlier tokens' tags no longer
 * check, so a replayed one is refused without revoking anything, and the
 * current token keeps working, as its hash still matches.
 *
 * @module auth/cli-credentials/refresh-token
 */
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/** The credentials that are renewed with a refresh token. */
export type RefreshTokenKind = "cli-sign-in" | "ai-app-pass";

/**
 * Each kind's prefix, and the label that separates its tag's key from any
 * other key derived from the same secret.
 */
const KINDS = {
  "cli-sign-in": {
    prefix: "nxcli_",
    tagKeyLabel: "nextly cli sign-in refresh token tag v1",
  },
  "ai-app-pass": {
    prefix: "nxapp_",
    tagKeyLabel: "nextly ai-app pass refresh token tag v1",
  },
} as const satisfies Record<
  RefreshTokenKind,
  { prefix: string; tagKeyLabel: string }
>;

/**
 * The shape of a credential's id, as {@link newCredentialId} makes it:
 * `ncc_` and 32 lowercase hex digits. The one definition, read by the
 * refresh token's own pattern below and by the activity log, which keeps a
 * credential's id beside each action and must recognise this shape.
 */
export const CREDENTIAL_ID_PATTERN = /^ncc_[0-9a-f]{32}$/;

/** The id's shape without its anchors, for building a longer pattern. */
const CREDENTIAL_ID_SHAPE = CREDENTIAL_ID_PATTERN.source.slice(1, -1);

/** A token of `kind`'s shape, its prefix first. */
function tokenPattern(kind: RefreshTokenKind): RegExp {
  return new RegExp(
    `^${KINDS[kind].prefix}(${CREDENTIAL_ID_SHAPE})\\.(0|[1-9][0-9]{0,8})\\.([A-Za-z0-9_-]{43})\\.([A-Za-z0-9_-]{43})$`
  );
}

const TOKEN_PATTERNS: Readonly<Record<RefreshTokenKind, RegExp>> = {
  "cli-sign-in": tokenPattern("cli-sign-in"),
  "ai-app-pass": tokenPattern("ai-app-pass"),
};

/** A refresh token's parts, once its shape has been read. */
export interface ParsedRefreshToken {
  kind: RefreshTokenKind;
  credentialId: string;
  generation: number;
  random: string;
  /** The tag over the other parts, checked by {@link refreshTokenTagHolds}. */
  tag: string;
}

function tagKey(secret: string, kind: RefreshTokenKind): Buffer {
  return createHmac("sha256", secret).update(KINDS[kind].tagKeyLabel).digest();
}

function tagOf(
  secret: string,
  kind: RefreshTokenKind,
  credentialId: string,
  generation: number,
  random: string
): string {
  return createHmac("sha256", tagKey(secret, kind))
    .update(`${credentialId}.${generation}.${random}`)
    .digest("base64url");
}

/**
 * A new refresh token for a credential at a generation, of `kind` (a CLI
 * sign-in's unless named).
 */
export function mintRefreshToken(
  secret: string,
  credentialId: string,
  generation: number,
  kind: RefreshTokenKind = "cli-sign-in"
): string {
  const random = randomBytes(32).toString("base64url");
  const tag = tagOf(secret, kind, credentialId, generation, random);
  return `${KINDS[kind].prefix}${credentialId}.${generation}.${random}.${tag}`;
}

/**
 * The token's parts, or null when it is not a refresh token of `kind` (a CLI
 * sign-in's unless named): a token of the other kind is not read as this one.
 */
export function parseRefreshToken(
  token: string,
  kind: RefreshTokenKind = "cli-sign-in"
): ParsedRefreshToken | null {
  const match = TOKEN_PATTERNS[kind].exec(token);
  if (!match) return null;
  return {
    kind,
    credentialId: match[1],
    generation: Number(match[2]),
    random: match[3],
    tag: match[4],
  };
}

/**
 * Whether the token's tag is the site's own, so the token was issued by this
 * site under its current secret. Compared in constant time.
 */
export function refreshTokenTagHolds(
  secret: string,
  parsed: ParsedRefreshToken
): boolean {
  const expected = Buffer.from(
    tagOf(
      secret,
      parsed.kind,
      parsed.credentialId,
      parsed.generation,
      parsed.random
    )
  );
  const presented = Buffer.from(parsed.tag);
  return (
    expected.length === presented.length && timingSafeEqual(expected, presented)
  );
}

/**
 * What the row stores for a refresh token: its SHA-256, hex-encoded. Plain
 * SHA-256 rather than a slow hash, because the token carries 256 random bits
 * and cannot be guessed from its digest.
 */
export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A new credential id: `ncc_` and 128 random bits. */
export function newCredentialId(): string {
  return `ncc_${randomBytes(16).toString("hex")}`;
}
