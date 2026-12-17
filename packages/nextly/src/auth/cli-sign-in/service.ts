/**
 * The command line's two ways of signing in to a site, from the moment it
 * asks to the moment it holds a sign-in.
 *
 * **Browser** (RFC 8252 with PKCE): the command line starts a sign-in with
 * the SHA-256 of a verifier it keeps, its loopback listener and a state, and
 * opens the site's page for it. The person, signed in to the admin there,
 * approves; the browser is sent back to the listener with a one-use code and
 * the state; the command line exchanges the code with its verifier. The code
 * alone is worth nothing, so one seen on the way cannot be spent by anyone
 * else, and a code presented with the wrong verifier is spent there and then.
 *
 * **Phone** (RFC 8628's shape): the command line starts a sign-in and shows
 * a short code and a link. The person, signed in on another device, enters
 * or follows the code, compares it with the terminal's and approves. The
 * command line, polling with a token only it holds, receives its sign-in
 * once. The site's configuration can turn this way off; a sign-in started
 * before then is refused at its next step.
 *
 * Every sign-in lasts ten minutes, is decided once and finished once. The
 * sign-in itself is made by the CLI credential service for the person who
 * approved, never for anyone the command line names.
 *
 * This service decides; the routes in front of it read the person's session,
 * limit how often a code may be entered, and write the audit trail.
 *
 * @module auth/cli-sign-in/service
 */
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import type {
  CliCredentialService,
  CliSignInTokens,
} from "../cli-credentials/service";

import { loopbackRedirect } from "./loopback";
import { pkceVerifierHolds, isPkceChallenge } from "./pkce";
import { plainText } from "./plain-text";
import type {
  CliSignInFlow,
  CliSignInRequestRow,
  CliSignInRequestStore,
} from "./store";
import {
  formatUserCode,
  newUserCode as drawUserCode,
  normalizeUserCode,
} from "./user-code";

/** How long a sign-in waits, and how often the command line polls. */
export const CLI_SIGN_IN_LIFETIMES = {
  requestMs: 10 * 60_000,
  pollIntervalSeconds: 5,
} as const;

/**
 * The strategy each way is recorded under on the sign-in audit trail, beside
 * `password` and the plugins' own.
 */
export const CLI_SIGN_IN_STRATEGIES = {
  browser: "cli-browser",
  phone: "cli-phone",
} as const satisfies Record<CliSignInFlow, string>;

/** Why a step was refused. */
export type CliSignInRefusal =
  /** Not a sign-in this site started, or not this way's. */
  | "invalid"
  /** Past its ten minutes. */
  | "expired"
  /** Approved or denied already. */
  | "decided"
  /** The person said no. */
  | "denied"
  /** Finished already. */
  | "spent"
  /** No live, undecided phone sign-in has this code. */
  | "not-found"
  /** The site's configuration turns phone sign-in off. */
  | "phone-sign-in-off"
  /** The person who approved can no longer sign in. */
  | "account";

/** What the sign-in pages show of a sign-in. */
export interface CliSignInDetails {
  flow: CliSignInFlow;
  machine: string | null;
  system: string | null;
  place: string | null;
  /** The phone sign-in's code, to compare with the terminal's. */
  userCode: string | null;
  startedAt: Date;
  expiresAt: Date;
}

export type CliSignInResult<T extends object> =
  | ({ ok: true } & T)
  | { ok: false; reason: CliSignInRefusal };

/** What the command line said about itself. */
export interface CliDeviceDetails {
  machine: string | null;
  system: string | null;
  place: string | null;
}

export interface CliSignInService {
  startBrowser(
    input: CliDeviceDetails & {
      codeChallenge: string;
      redirectUri: string;
      state: string;
    }
  ): Promise<CliSignInResult<{ requestId: string; expiresAt: Date }>>;
  describeBrowser(
    requestId: string
  ): Promise<CliSignInResult<{ details: CliSignInDetails }>>;
  /** Approve for the signed-in person; the address to send the browser to. */
  approveBrowser(input: {
    requestId: string;
    userId: string;
  }): Promise<CliSignInResult<{ redirect: string }>>;
  denyBrowser(
    requestId: string
  ): Promise<CliSignInResult<{ redirect: string }>>;
  exchange(input: {
    requestId: string;
    code: string;
    codeVerifier: string;
  }): Promise<CliSignInResult<{ userId: string; tokens: CliSignInTokens }>>;

  startPhone(input: CliDeviceDetails): Promise<
    CliSignInResult<{
      userCode: string;
      pollToken: string;
      expiresAt: Date;
      intervalSeconds: number;
    }>
  >;
  findPhone(
    typedCode: string
  ): Promise<CliSignInResult<{ details: CliSignInDetails }>>;
  approvePhone(input: {
    userCode: string;
    userId: string;
  }): Promise<CliSignInResult<object>>;
  denyPhone(userCode: string): Promise<CliSignInResult<object>>;
  poll(
    pollToken: string
  ): Promise<
    | { ok: true; status: "pending" }
    | { ok: true; status: "signed-in"; userId: string; tokens: CliSignInTokens }
    | { ok: false; reason: CliSignInRefusal }
  >;
}

export interface CliSignInServiceDeps {
  store: CliSignInRequestStore;
  credentials: CliCredentialService;
  /** The site's signing secret, `NEXTLY_SECRET`. */
  secret: string;
  /** Whether the site's configuration allows phone sign-in, read per call. */
  phoneSignInAllowed: () => boolean;
  now?: () => number;
  /** Draws a short code; replaced in tests to make two sign-ins meet. */
  newUserCode?: () => string;
}

const REQUEST_ID_PATTERN = /^ncr_[0-9a-f]{32}$/;
const POLL_TOKEN_PATTERN = /^(ncr_[0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/;
/** A state the command line made: URL-safe, so it comes back unchanged. */
const STATE_PATTERN = /^[A-Za-z0-9._~-]{16,128}$/;
/** The longest machine or system name kept for the page. */
const LONGEST_DETAIL = 100;
/** How many codes are drawn before giving up on finding a free one. */
const CODE_DRAWS = 3;
/** Separates the short code's key from any other derived from the secret. */
const USER_CODE_KEY_LABEL = "nextly cli sign-in user code v1";

const refused = (reason: CliSignInRefusal) => ({ ok: false as const, reason });

/** A random secret of 256 bits, URL-safe. */
const randomSecret = () => randomBytes(32).toString("base64url");

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** Whether two hex digests are equal, in constant time. */
function sameDigest(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** A detail the command line sent, as the page may show it ({@link plainText}). */
function shownDetail(value: string | null): string | null {
  return plainText(value, LONGEST_DETAIL);
}

function detailsOf(
  row: CliSignInRequestRow,
  userCode: string | null
): CliSignInDetails {
  return {
    flow: row.flow,
    machine: row.machine,
    system: row.system,
    place: row.place,
    userCode,
    startedAt: new Date(row.createdAt),
    expiresAt: new Date(row.expiresAt),
  };
}

/** The browser address with the answer for the command line added. */
function redirectWith(redirectUri: string, answer: Record<string, string>) {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(answer)) {
    url.searchParams.set(name, value);
  }
  return url.href;
}

/**
 * Why an undecided sign-in of this way cannot be shown or decided now, or
 * null while it can.
 */
function openRefusal(
  row: CliSignInRequestRow | null,
  flow: CliSignInFlow,
  now: number
): CliSignInRefusal | null {
  if (!row || row.flow !== flow) return "invalid";
  if (row.approvedAt !== null || row.deniedAt !== null) return "decided";
  if (row.expiresAt <= now) return "expired";
  return null;
}

/**
 * Why an approved sign-in cannot be finished now, or null while it can:
 * finished, past its end, denied, or not approved yet.
 */
function finishRefusal(
  row: CliSignInRequestRow,
  now: number
): CliSignInRefusal | "pending" | null {
  if (row.spentAt !== null) return "spent";
  if (row.expiresAt <= now) return "expired";
  if (row.deniedAt !== null) return "denied";
  if (row.approvedBy === null) return "pending";
  return null;
}

/**
 * An approved browser sign-in's challenge and approver, when `code` is the
 * code the browser carried back for it; null otherwise.
 */
function exchangeable(
  row: CliSignInRequestRow,
  code: string
): { codeChallenge: string; approvedBy: string } | null {
  if (
    row.exchangeCodeHash === null ||
    row.codeChallenge === null ||
    row.approvedBy === null ||
    !sameDigest(sha256(code), row.exchangeCodeHash)
  ) {
    return null;
  }
  return { codeChallenge: row.codeChallenge, approvedBy: row.approvedBy };
}

export function createCliSignInService(
  deps: CliSignInServiceDeps
): CliSignInService {
  const { store, credentials } = deps;
  const now = deps.now ?? Date.now;
  const draw = deps.newUserCode ?? drawUserCode;
  const userCodeKey = createHmac("sha256", deps.secret)
    .update(USER_CODE_KEY_LABEL)
    .digest();
  const hashUserCode = (code: string) =>
    createHmac("sha256", userCodeKey).update(code).digest("hex");

  /** A new record of this way, with what both ways keep. */
  function newRow(
    flow: CliSignInFlow,
    device: CliDeviceDetails,
    at: number
  ): CliSignInRequestRow {
    return {
      id: `ncr_${randomBytes(16).toString("hex")}`,
      flow,
      codeChallenge: null,
      redirectUri: null,
      state: null,
      userCodeHash: null,
      pollTokenHash: null,
      machine: shownDetail(device.machine),
      system: shownDetail(device.system),
      place: shownDetail(device.place),
      createdAt: at,
      expiresAt: at + CLI_SIGN_IN_LIFETIMES.requestMs,
      approvedBy: null,
      approvedAt: null,
      approverSessionEpoch: null,
      deniedAt: null,
      exchangeCodeHash: null,
      spentAt: null,
    };
  }

  /**
   * Make the sign-in for whoever approved, once: the spend is what only one
   * caller wins, so two exchanges or polls never make two sign-ins.
   */
  /**
   * Issue the sign-in, then spend the request. In that order, an issuance
   * that fails (a lost connection) leaves the approved request to finish on
   * the command line's next try, where spending first would have used it up
   * with nothing handed out. The spend still decides the one winner: a
   * finish that loses it ends the credential it was just issued, which
   * nobody was given.
   */
  async function finish(row: CliSignInRequestRow, approvedBy: string) {
    // Every approval records the approver's epoch; one without it is not an
    // approval this service made.
    if (row.approverSessionEpoch === null) return refused("invalid");
    const signedIn = await credentials.signIn({
      userId: approvedBy,
      machine: row.machine,
      // Refused if the approver's sessions were ended since the approval.
      sessionEpoch: row.approverSessionEpoch,
    });
    if (!signedIn.ok) {
      return refused(signedIn.reason === "account" ? "account" : "invalid");
    }
    if (!(await store.spend(row.id, now()))) {
      await credentials.revoke(
        { credentialId: signedIn.credentialId, userId: approvedBy },
        "revoked"
      );
      return refused("spent");
    }
    const { ok: _ok, ...tokens } = signedIn;
    return { ok: true as const, userId: approvedBy, tokens };
  }

  /** The live, undecided phone sign-in with this typed code, if any. */
  async function phoneByCode(typed: string) {
    const code = normalizeUserCode(typed);
    if (code === null) return null;
    const row = await store.findByUserCodeHash(hashUserCode(code), now());
    return row && row.flow === "phone" ? { row, code } : null;
  }

  /**
   * The browser sign-in a decision is about, while it can still be decided,
   * with where to send the browser back to and the time the decision is
   * judged at: read after the lookup, so a lookup that outlasts the
   * sign-in's end never decides it.
   */
  async function decidableBrowserRow(requestId: string): Promise<
    | {
        row: CliSignInRequestRow;
        redirectUri: string;
        state: string;
        at: number;
      }
    | { refusal: CliSignInRefusal }
  > {
    const row = await browserRow(requestId);
    const at = now();
    const refusal = openRefusal(row, "browser", at);
    if (refusal || !row?.redirectUri || !row.state) {
      return { refusal: refusal ?? "invalid" };
    }
    return { row, redirectUri: row.redirectUri, state: row.state, at };
  }

  /** The phone sign-in a poll token names, when the token is that sign-in's. */
  async function phoneRowFor(
    pollToken: string
  ): Promise<CliSignInRequestRow | null> {
    const parsed = POLL_TOKEN_PATTERN.exec(pollToken);
    const row = parsed ? await store.find(parsed[1]) : null;
    if (
      !row ||
      row.flow !== "phone" ||
      row.pollTokenHash === null ||
      !sameDigest(sha256(pollToken), row.pollTokenHash)
    ) {
      return null;
    }
    return row;
  }

  async function browserRow(requestId: string) {
    return REQUEST_ID_PATTERN.test(requestId)
      ? store.find(requestId)
      : Promise.resolve(null);
  }

  return {
    async startBrowser(input) {
      const redirect = loopbackRedirect(input.redirectUri);
      if (
        !redirect ||
        !isPkceChallenge(input.codeChallenge) ||
        !STATE_PATTERN.test(input.state)
      ) {
        return refused("invalid");
      }
      const at = now();
      await store.sweep(at);
      const row = {
        ...newRow("browser", input, at),
        codeChallenge: input.codeChallenge,
        redirectUri: redirect.href,
        state: input.state,
      };
      await store.insert(row);
      return {
        ok: true,
        requestId: row.id,
        expiresAt: new Date(row.expiresAt),
      };
    },

    async describeBrowser(requestId) {
      const row = await browserRow(requestId);
      const refusal = openRefusal(row, "browser", now());
      if (refusal || !row) return refused(refusal ?? "invalid");
      return { ok: true, details: detailsOf(row, null) };
    },

    async approveBrowser({ requestId, userId }) {
      const epoch = await credentials.sessionEpochOf(userId);
      if (epoch === null) return refused("account");
      const open = await decidableBrowserRow(requestId);
      if ("refusal" in open) return refused(open.refusal);
      const code = randomSecret();
      const decided = await store.decide(
        open.row.id,
        {
          approvedBy: userId,
          approvedAt: open.at,
          approverSessionEpoch: epoch,
          exchangeCodeHash: sha256(code),
        },
        open.at
      );
      if (!decided) return refused("decided");
      return {
        ok: true,
        redirect: redirectWith(open.redirectUri, { code, state: open.state }),
      };
    },

    async denyBrowser(requestId) {
      const open = await decidableBrowserRow(requestId);
      if ("refusal" in open) return refused(open.refusal);
      if (!(await store.decide(open.row.id, { deniedAt: open.at }, open.at))) {
        return refused("decided");
      }
      return {
        ok: true,
        redirect: redirectWith(open.redirectUri, {
          error: "access_denied",
          state: open.state,
        }),
      };
    },

    async exchange({ requestId, code, codeVerifier }) {
      const row = await browserRow(requestId);
      if (!row || row.flow !== "browser") return refused("invalid");
      const refusal = finishRefusal(row, now());
      if (refusal === "pending") return refused("invalid");
      if (refusal) return refused(refusal);
      const approved = exchangeable(row, code);
      if (!approved) return refused("invalid");
      if (!pkceVerifierHolds(codeVerifier, approved.codeChallenge)) {
        // The code without its verifier was taken from the command line:
        // spent now, so whoever holds it cannot keep trying.
        await store.spend(row.id, now());
        return refused("invalid");
      }
      return finish(row, approved.approvedBy);
    },

    async startPhone(device) {
      if (!deps.phoneSignInAllowed()) return refused("phone-sign-in-off");
      const at = now();
      await store.sweep(at);
      for (let draws = 0; draws < CODE_DRAWS; draws++) {
        const code = draw();
        const row = newRow("phone", device, at);
        const pollToken = `${row.id}.${randomSecret()}`;
        const kept = await store.insert({
          ...row,
          userCodeHash: hashUserCode(code),
          pollTokenHash: sha256(pollToken),
        });
        if (!kept) continue;
        return {
          ok: true,
          userCode: formatUserCode(code),
          pollToken,
          expiresAt: new Date(row.expiresAt),
          intervalSeconds: CLI_SIGN_IN_LIFETIMES.pollIntervalSeconds,
        };
      }
      return refused("invalid");
    },

    async findPhone(typedCode) {
      if (!deps.phoneSignInAllowed()) return refused("phone-sign-in-off");
      const found = await phoneByCode(typedCode);
      if (!found) return refused("not-found");
      return {
        ok: true,
        details: detailsOf(found.row, formatUserCode(found.code)),
      };
    },

    async approvePhone({ userCode, userId }) {
      if (!deps.phoneSignInAllowed()) return refused("phone-sign-in-off");
      const epoch = await credentials.sessionEpochOf(userId);
      if (epoch === null) return refused("account");
      const found = await phoneByCode(userCode);
      const at = now();
      if (
        !found ||
        !(await store.decide(
          found.row.id,
          {
            approvedBy: userId,
            approvedAt: at,
            approverSessionEpoch: epoch,
            exchangeCodeHash: null,
          },
          at
        ))
      ) {
        return refused("not-found");
      }
      return { ok: true };
    },

    async denyPhone(userCode) {
      const found = await phoneByCode(userCode);
      const at = now();
      if (!found || !(await store.decide(found.row.id, { deniedAt: at }, at))) {
        return refused("not-found");
      }
      return { ok: true };
    },

    async poll(pollToken) {
      const row = await phoneRowFor(pollToken);
      if (!row) return refused("invalid");
      if (!deps.phoneSignInAllowed()) return refused("phone-sign-in-off");
      const refusal = finishRefusal(row, now());
      if (refusal === "pending") return { ok: true, status: "pending" };
      if (refusal || row.approvedBy === null) {
        return refused(refusal ?? "invalid");
      }
      const finished = await finish(row, row.approvedBy);
      return finished.ok ? { ...finished, status: "signed-in" } : finished;
    },
  };
}
