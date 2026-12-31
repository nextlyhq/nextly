/**
 * A password-reset or verification link goes to the address on the account, asked for with capitals
 * too, and a reset with spaces round the address. Any other address is answered as one nobody holds,
 * and a link is redeemed only while the account holds the address it names.
 */
import { createHash } from "node:crypto";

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

const SERVER = "http://localhost";
const CSRF = "c".repeat(64);
const HELD = "ann.holder@example.com";
const NOBODY = "nobody.here@example.com";
const NEW_PASSWORD = "Another-Passw0rd-entirely!";

/** Other spellings of the address the account holds. */
const SAME = {
  "as it is held": HELD,
  "in capitals": "ANN.HOLDER@Example.COM",
  "with spaces round it": `  ${HELD} `,
};
/** Addresses that are not the one the account holds, however alike they look. */
const OTHER = {
  "another name": "bob.holder@example.com",
  "another domain": "ann.holder@example.org",
  "part of it": "ann.holder@example.co",
  "an accent in the domain": "ann.holder@exámple.com",
  "an accent before the @": "ánn.holder@example.com",
  "a full-width letter": "ann.holder@ｅxample.com",
  "a character with no width": "ann.holder@exam\u200bple.com",
};

let t: TestNextly;
let handlers: ReturnType<typeof createDynamicHandlers>;
let sends: ReturnType<typeof vi.spyOn>;

const post = (path: string, body: unknown): Promise<Response> => {
  const params = path.split("/");
  return handlers.POST(
    new Request(`${SERVER}/admin/api/${path}`, {
      method: "POST",
      headers: {
        host: "localhost",
        origin: SERVER,
        "content-type": "application/json",
        cookie: `nextly_csrf=${CSRF}`,
        "x-csrf-token": CSRF,
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params }) } as never
  );
};
/** What an answer says, without the id each request has of its own. */
const said = async (response: Response) => {
  const body = (await response.json()) as { error?: { requestId?: string } };
  if (body.error) delete body.error.requestId;
  return { status: response.status, body };
};
/** Every link handed to the email service: to whom, and its token. */
const links = (template: string): { to: string; token: string }[] =>
  (sends.mock.calls as [string, string, { token: string }][])
    .filter(([name]) => name === template)
    .map(([, to, { token }]) => ({ to, token }));
const account = async () => {
  const [row] = (await t.adapter.select("users", {})) as Record<
    string,
    unknown
  >[];
  return {
    password: row?.password_hash ?? row?.passwordHash ?? null,
    verified: row?.email_verified ?? row?.emailVerified ?? null,
  };
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", SERVER);
  _resetEnvCache();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  vi.restoreAllMocks();
  await t?.destroy();
});

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  const tables = getDialectTables(dialect);
  const db = () =>
    t.adapter.getDrizzle() as unknown as {
      insert: (table: unknown) => {
        values: (row: unknown) => Promise<unknown>;
      };
    };
  const boot = async (verified: Date | null, held: string = HELD) => {
    t = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
    await db().insert(tables.users).values({
      id: "holder",
      email: held,
      name: "Ann Holder",
      emailVerified: verified,
      isActive: true,
      passwordHash: null,
    });
    const email = t.getService("emailService") as unknown as EmailService;
    sends = vi
      .spyOn(email, "sendWithTemplate")
      .mockResolvedValue({ success: true } as never);
    handlers = createDynamicHandlers();
  };

  it("mails a reset link to the address held, in whatever spelling it is asked with", async () => {
    await boot(new Date());
    for (const [how, typed] of Object.entries(SAME)) {
      sends.mockClear();
      await post("auth/forgot-password", { email: typed });
      expect(
        links("password-reset").map(link => link.to),
        how
      ).toEqual([HELD]);
    }
    const [link] = links("password-reset");
    const reset = await post("auth/reset-password", {
      token: link?.token,
      newPassword: NEW_PASSWORD,
    });
    expect(reset.status).toBe(200);
    expect((await account()).password).not.toBeNull();
  });

  it("answers any other address as one nobody holds, and mails nothing", async () => {
    await boot(new Date());
    const nobody = await said(
      await post("auth/forgot-password", { email: NOBODY })
    );
    for (const [how, typed] of Object.entries(OTHER)) {
      const answer = await said(
        await post("auth/forgot-password", { email: typed })
      );
      expect(answer, how).toEqual(nobody);
      const direct = (await t.nextly.forgotPassword({
        email: typed,
        disableEmail: true,
      })) as { token?: string };
      expect(direct.token, how).toBeUndefined();
    }
    expect(sends).not.toHaveBeenCalled();
    expect(await t.adapter.select("password_reset_tokens", {})).toEqual([]);
  });

  it("refuses a link once the account holds another address", async () => {
    await boot(new Date());
    await post("auth/forgot-password", { email: HELD });
    const [link] = links("password-reset");
    expect(link?.to).toBe(HELD);
    await t.adapter.update(
      "users",
      { email: "ann.moved@example.com" },
      { and: [{ column: "id", op: "=", value: "holder" }] }
    );
    const reset = await post("auth/reset-password", {
      token: link?.token,
      newPassword: NEW_PASSWORD,
    });
    expect(reset.status).toBe(400);
    expect((await account()).password).toBeNull();
  });

  it("mails a verification link to the address held alone", async () => {
    await boot(null);
    for (const [how, typed] of Object.entries({
      "as it is held": SAME["as it is held"],
      "in capitals": SAME["in capitals"],
    })) {
      sends.mockClear();
      await post("auth/verify-email/resend", { email: typed });
      expect(
        links("email-verification").map(link => link.to),
        how
      ).toEqual([HELD]);
    }
    sends.mockClear();
    for (const typed of Object.values(OTHER)) {
      await post("auth/verify-email/resend", { email: typed });
    }
    expect(sends).not.toHaveBeenCalled();
  });

  it("refuses a stored link that names another address", async () => {
    await boot(null);
    let n = 0;
    for (const [how, typed] of Object.entries(OTHER)) {
      n += 1;
      const token = `stored-${n}`;
      const row = {
        identifier: typed,
        userId: "holder",
        tokenHash: createHash("sha256").update(token).digest("hex"),
        expires: new Date(Date.now() + 3_600_000),
      };
      await db().insert(tables.passwordResetTokens).values(row);
      await db().insert(tables.emailVerificationTokens).values(row);
      const reset = await post("auth/reset-password", {
        token,
        newPassword: NEW_PASSWORD,
      });
      expect(reset.status, how).toBe(400);
      const verified = await post("auth/verify-email", { token });
      expect(verified.status, how).toBe(400);
    }
    expect(await account()).toEqual({ password: null, verified: null });
  });
});
