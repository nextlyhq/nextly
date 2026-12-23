/**
 * A fixture AI app, as the AI apps' door would describe it to core: its
 * client id, the redirect address it gave, and a PKCE pair (S256). Shared by
 * the AI-app pass tests, so each consents and exchanges a code the way a real
 * app would.
 */
import { createHash } from "node:crypto";

/** The app's own PKCE verifier, 43 unreserved characters, and its challenge. */
export const CODE_VERIFIER = "fixture-verifier-".repeat(3).slice(0, 43);
export const CODE_CHALLENGE = createHash("sha256")
  .update(CODE_VERIFIER)
  .digest("base64url");

export const CLIENT_ID = "https://app.example/oauth/client.json";
export const REDIRECT_URI = "http://127.0.0.1:33418/callback";

/** What a consent names about the app, beside the connection and audience. */
export const CLIENT = {
  clientId: CLIENT_ID,
  redirectUri: REDIRECT_URI,
  codeChallenge: CODE_CHALLENGE,
  scope: "content:read",
} as const;

/** What the app presents at the exchange. */
export const EXCHANGE = {
  codeVerifier: CODE_VERIFIER,
  clientId: CLIENT_ID,
  redirectUri: REDIRECT_URI,
} as const;

/** What the app presents at a renewal. */
export const RENEWAL = { clientId: CLIENT_ID } as const;
