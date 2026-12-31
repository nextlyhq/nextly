/**
 * A password-reset link names an address only the site has said is its own.
 *
 * With no fixed app address, the link is built from the address the request
 * came in on. The `Host` header is whatever the sender wrote, so a reset
 * requested with `Host: evil.com` would mail the account holder a link that
 * hands their token to evil.com. These cases drive the real REST route, with
 * a valid CSRF pair and the server's own origin, the way a forger with curl
 * would, and watch what the email service is asked to send.
 *
 * The refusal must also be the same for every address: one that only an
 * existing account triggered would tell a stranger which emails have
 * accounts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDialectTables } from "../../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../../routeHandler";
import { _resetEnvCache } from "../../../../shared/lib/env";
import type { EmailService } from "../../../email/services/email-service";

/** The address the server reads as its own; a forger sends a Host beside it. */
const SERVER = "http://localhost";
const CSRF = "c".repeat(64);
const EMAIL = "reset-address@example.com";
const MISSING = "nobody-here@example.com";
/** An account that has not verified its email yet, which a resend is for. */
const UNVERIFIED = "not-yet-verified@example.com";

interface TestDb {
  insert: (table: unknown) => { values: (data: unknown) => Promise<unknown> };
}

let current: TestNextly | undefined;

/**
 * Sets the fixed app address, or unsets it, and drops the validated
 * environment so the next read sees it. NODE_ENV is stubbed without a reset:
 * the address rule reads it from `process.env` directly, and re-validating
 * under production would ask for production-only settings this test has no
 * use for.
 */
function setAppUrl(value: string | undefined): void {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", value);
  _resetEnvCache();
}

beforeEach(() => {
  setAppUrl(undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

/** A forgot-password POST carrying `host`, past CSRF as a forger can get it. */
function forgotPassword(
  host: string,
  email: string,
  handlers: ReturnType<typeof createDynamicHandlers>
): Promise<Response> {
  return authPost(["auth", "forgot-password"], host, email, handlers);
}

/** A verification-resend POST carrying `host`, past CSRF as a forger can get it. */
function resendVerification(
  host: string,
  email: string,
  handlers: ReturnType<typeof createDynamicHandlers>
): Promise<Response> {
  return authPost(["auth", "verify-email", "resend"], host, email, handlers);
}

/** An auth POST of `{ email }` to `path`, with `host`, past CSRF. */
function authPost(
  path: string[],
  host: string,
  email: string,
  handlers: ReturnType<typeof createDynamicHandlers>
): Promise<Response> {
  const request = new Request(`${SERVER}/admin/api/${path.join("/")}`, {
    method: "POST",
    headers: {
      host,
      origin: SERVER,
      "content-type": "application/json",
      cookie: `nextly_csrf=${CSRF}`,
      "x-csrf-token": CSRF,
    },
    body: JSON.stringify({ email }),
  });
  return handlers.POST(request, {
    params: Promise.resolve({ params: path }),
  });
}

/** What a response says, status and body, for comparing two answers. */
async function answerOf(
  response: Response
): Promise<{ status: number; body: unknown }> {
  const body = (await response.json()) as Record<string, unknown>;
  // The request id differs per request and says nothing about the account.
  const error = body.error as Record<string, unknown> | undefined;
  if (error !== undefined) delete error.requestId;
  return { status: response.status, body };
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  let sends: ReturnType<typeof vi.spyOn>;
  let handlers: ReturnType<typeof createDynamicHandlers>;

  beforeEach(async () => {
    current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
    const db = current.adapter.getDrizzle() as unknown as TestDb;
    await db.insert(getDialectTables(dialect).users).values({
      id: "reset-address-user",
      email: EMAIL,
      name: "Reset Address User",
      emailVerified: new Date(),
      isActive: true,
      passwordHash: null,
    });
    await db.insert(getDialectTables(dialect).users).values({
      id: "reset-address-unverified",
      email: UNVERIFIED,
      name: "Not Yet Verified",
      emailVerified: null,
      isActive: true,
      passwordHash: null,
    });
    const email = current.getService("emailService") as unknown as EmailService;
    sends = vi
      .spyOn(email, "sendWithTemplate")
      .mockResolvedValue({ success: true } as never);
    handlers = createDynamicHandlers();
  });

  it("sends no reset email for a forged Host, and puts the forged host in no link", async () => {
    const response = await forgotPassword("evil.com", EMAIL, handlers);

    expect(sends).not.toHaveBeenCalled();
    expect(JSON.stringify(await response.json())).not.toMatch(
      /https?:\/\/evil\.com\/admin/
    );
  });

  it("answers a forged Host the same for an account that exists and one that does not", async () => {
    const existing = await answerOf(
      await forgotPassword("evil.com", EMAIL, handlers)
    );
    const missing = await answerOf(
      await forgotPassword("evil.com", MISSING, handlers)
    );

    expect(existing).toEqual(missing);
    expect(sends).not.toHaveBeenCalled();
  });

  /**
   * A resend asks the link's address before it looks the account up, as a
   * reset does: a refusal that only an account waiting for verification
   * reached would tell a stranger which addresses have one.
   */
  it("answers a forged Host's verification resend the same for an account waiting for it and one that does not exist", async () => {
    const waiting = await answerOf(
      await resendVerification("evil.com", UNVERIFIED, handlers)
    );
    const missing = await answerOf(
      await resendVerification("evil.com", MISSING, handlers)
    );

    expect(waiting).toEqual(missing);
    expect(sends).not.toHaveBeenCalled();
  });

  it("names the setting to add, with the request's own address as its value", async () => {
    const answer = await answerOf(
      await forgotPassword("evil.com", EMAIL, handlers)
    );

    expect(JSON.stringify(answer.body)).toContain(
      "NEXT_PUBLIC_APP_URL=http://evil.com"
    );
  });

  it("in production, refuses this machine's address with the plain message and sends nothing", async () => {
    vi.stubEnv("NODE_ENV", "production");

    const answer = await answerOf(
      await forgotPassword("127.0.0.1:3000", EMAIL, handlers)
    );

    expect(sends).not.toHaveBeenCalled();
    expect(JSON.stringify(answer.body)).toContain(
      "NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000"
    );
  });

  it("in development, links to the port the request came in on", async () => {
    vi.stubEnv("NODE_ENV", "development");

    await forgotPassword("localhost:3001", EMAIL, handlers);

    expect(sends).toHaveBeenCalledTimes(1);
    const variables = sends.mock.calls[0]?.[2] as { resetLink: string };
    expect(variables.resetLink).toMatch(
      /^http:\/\/localhost:3001\/admin\/reset-password\?token=/
    );
  });

  it("uses NEXT_PUBLIC_APP_URL when set, whatever Host the request carries", async () => {
    setAppUrl("https://cms.example.com");

    await forgotPassword("evil.com", EMAIL, handlers);

    expect(sends).toHaveBeenCalledTimes(1);
    const variables = sends.mock.calls[0]?.[2] as { resetLink: string };
    expect(variables.resetLink).toMatch(
      /^https:\/\/cms\.example\.com\/admin\/reset-password\?token=/
    );
  });
});
