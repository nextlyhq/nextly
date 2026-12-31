/**
 * Email by the site's environment, end to end, through a real SMTP provider
 * set up as the site's default and an SMTP server of the test's own that
 * records each envelope it is handed:
 *
 * - a local site sends nothing to the server, whatever provider is set up,
 *   and writes each email to the log, naming the local site, a provider's
 *   test included;
 * - a staging site with a catch-all address sends every email to it alone,
 *   through the provider: the envelope's one recipient is the catch-all
 *   address, and the message names who it was meant for, a staff password
 *   reset included;
 * - a staging site with none sends nothing and writes to the log;
 * - a production site sends as addressed, copies included.
 *
 * And "Email isn't sending" reads the log as the intended place on a site
 * whose environment writes there, though staging runs in production mode, as
 * it reads it in development; on a production site with no provider, the log
 * still reaches nobody.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createServer, type Server, type Socket } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { setCatchAllAddress } from "../../environments/catch-all/store";
import type { SiteEnvironment } from "../../environments/environments";
import type { MetaService } from "../../meta/services/meta-service";
import { readEmailSending } from "../email-not-sending";
import type { EmailProviderService } from "../services/email-provider-service";
import type { EmailTemplateService } from "../services/email-template-service";

const CATCH_ALL = "qa@harborcafe.com";
const STAFF = "maria@harborcafe.com";
const ORDER = {
  to: ["alice@customer.example", "bob@customer.example"],
  cc: ["carol@customer.example"],
  bcc: ["dan@customer.example"],
  subject: "Your order",
  html: "<p>Thanks for your order.</p>",
};

/** One message as the SMTP server received it: its envelope and its text. */
interface Received {
  from: string;
  to: string[];
  data: string;
}

/** An SMTP server on this machine that takes every message and keeps it. */
interface FakeSmtp {
  port: number;
  received: Received[];
  close(): Promise<void>;
}

/** One SMTP session as the fake server keeps it: the message being sent, and where it is. */
interface Session {
  message: Received;
  inData: boolean;
}

/** A fresh message, nothing named yet. */
function emptyMessage(): Received {
  return { from: "", to: [], data: "" };
}

/** A line of a message's text, until the lone dot that ends it. */
function dataLine(
  session: Session,
  line: string,
  received: Received[]
): string | undefined {
  if (line !== ".") {
    // A leading dot is doubled on the wire.
    session.message.data += `${line.startsWith("..") ? line.slice(1) : line}\n`;
    return undefined;
  }
  session.inData = false;
  received.push(session.message);
  session.message = emptyMessage();
  return "250 queued";
}

/** The reply to one command, the envelope's addresses kept as they are named. */
function commandLine(session: Session, line: string): string {
  const command = line.toUpperCase();
  if (command.startsWith("MAIL FROM:")) {
    session.message.from = mailbox(line.slice("MAIL FROM:".length));
  } else if (command.startsWith("RCPT TO:")) {
    session.message.to.push(mailbox(line.slice("RCPT TO:".length)));
  } else if (command === "DATA") {
    session.inData = true;
    return "354 go ahead";
  } else if (command === "QUIT") {
    return "221 bye";
  }
  return "250 ok";
}

/** Answer one SMTP session, recording what each message's envelope named. */
function answer(socket: Socket, received: Received[]): void {
  const session: Session = { message: emptyMessage(), inData: false };
  let buffered = "";
  socket.setEncoding("utf8");
  socket.write("220 smtp.test ESMTP\r\n");
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    const lines = buffered.split("\r\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      const reply = session.inData
        ? dataLine(session, line, received)
        : commandLine(session, line);
      if (reply === "221 bye") socket.end(`${reply}\r\n`);
      else if (reply !== undefined) socket.write(`${reply}\r\n`);
    }
  });
  socket.on("error", () => undefined);
}

/** The address in an SMTP path: `<a@b> SIZE=1` is `a@b`. */
function mailbox(path: string): string {
  return /<([^>]*)>/.exec(path)?.[1] ?? path.trim();
}

async function fakeSmtp(): Promise<FakeSmtp> {
  const received: Received[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    answer(socket, received);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the fake SMTP server has no port");
  }
  return {
    port: address.port,
    received,
    close: () =>
      new Promise<void>(resolve => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A message's text with quoted-printable soft line breaks joined. */
function readable(data: string): string {
  return data.replace(/=\r?\n/g, "");
}

let current: TestNextly | undefined;
let smtp: FakeSmtp | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  await smtp?.close();
  smtp = undefined;
  vi.unstubAllEnvs();
  _resetEnvCache();
  vi.restoreAllMocks();
});

/**
 * A site in `environment` on `dialect`, with an SMTP provider set up as its
 * default that sends to the test's own server, and every log line kept.
 */
async function site(
  dialect: TestDialect,
  environment: SiteEnvironment,
  { provider = true }: { provider?: boolean } = {}
) {
  // Read once, when the site first asks: before the boot, as a deploy sets it.
  vi.stubEnv("NEXTLY_ENV", environment);
  smtp = await fakeSmtp();
  current = await createTestNextly({ dialect });
  const t = current;
  const providers = t.getService(
    "emailProviderService"
  ) as unknown as EmailProviderService;
  if (provider)
    await providers.createProvider({
      name: "Harbor SMTP",
      type: "smtp",
      fromEmail: "hello@harborcafe.com",
      fromName: null,
      configuration: {
        host: "127.0.0.1",
        port: smtp.port,
        secure: false,
        auth: { user: "", pass: "" },
      },
      isDefault: true,
      isActive: true,
    });
  const lines: string[] = [];
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  return { t, providers, received: smtp.received, lines };
}

/** The delivery log's rows, by the columns that hold no address. */
async function deliveries(t: TestNextly) {
  return t.adapter.select<{
    providerType: string;
    recipientKind: string;
    status: string;
  }>("email_deliveries", {
    columns: ["providerType", "recipientKind", "status"],
  });
}

/** Whether every delivery the site recorded is one the log took, and there are some. */
async function logged(t: TestNextly): Promise<boolean> {
  const rows = await deliveries(t);
  return rows.length > 0 && rows.every(row => row.providerType === "log");
}

describe.each(getConfiguredTestDialects())(
  "email by the site's environment — %s",
  (dialect: TestDialect) => {
    it("a local site writes every email to the log, naming the local site, and sends nothing through its SMTP provider", async () => {
      const { t, received, lines } = await site(dialect, "local");

      const result = await t.nextly.email.send(ORDER);

      expect(result.success).toBe(true);
      expect(received).toEqual([]);
      expect(lines.join("\n")).toContain(
        "[nextly/email] message written to the log (local site):"
      );
      const rows = await deliveries(t);
      expect(rows).toHaveLength(4);
      expect(
        new Set(rows.map(row => [row.providerType, row.status].join()))
      ).toEqual(new Set(["log,sent"]));
    });

    it("a local site writes a provider's test to the log as well, and records it so", async () => {
      const { t, providers, received, lines } = await site(dialect, "local");
      const [provider] = await providers.listProviders();

      const result = await providers.testProvider(provider.id, STAFF);

      expect(result).toMatchObject({
        success: true,
        rule: { environment: "local", route: "log" },
      });
      expect(received).toEqual([]);
      expect(lines.join("\n")).toContain("(local site):");
      expect(await deliveries(t)).toEqual([
        { providerType: "log", recipientKind: "to", status: "sent" },
      ]);
    });

    it("a staging site sends every email to its catch-all address alone, through its SMTP provider, naming who it was meant for", async () => {
      const { t, received } = await site(dialect, "staging");
      await setCatchAllAddress(
        t.getService("metaService") as unknown as MetaService,
        CATCH_ALL
      );

      const result = await t.nextly.email.send(ORDER);

      expect(result.success).toBe(true);
      expect(received.map(message => message.to)).toEqual([[CATCH_ALL]]);
      const text = readable(received[0].data);
      expect(text).toContain(
        "To: alice@customer.example, bob@customer.example\nCc: carol@customer.example\nBcc: dan@customer.example"
      );
      // Addressed to the catch-all address alone: no copies in the headers,
      // which end at the first blank line.
      const [headers] = text.split("\n\n");
      expect(headers).toMatch(/^To: qa@harborcafe\.com$/m);
      expect(headers).not.toMatch(/^(Cc|Bcc):/m);
      expect(await deliveries(t)).toEqual([
        { providerType: "smtp", recipientKind: "to", status: "sent" },
      ]);
    });

    it("a staging site sends a staff member's password reset to its catch-all address too, naming them", async () => {
      // The reset link needs the site's address, which outside a request only this gives.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      _resetEnvCache();
      const { t, received } = await site(dialect, "staging");
      await setCatchAllAddress(
        t.getService("metaService") as unknown as MetaService,
        CATCH_ALL
      );
      // The site's own password reset email, as a real installation has it.
      await (
        t.getService("emailTemplateService") as unknown as EmailTemplateService
      ).ensureBuiltInTemplates();
      await t.nextly.users.create({
        email: STAFF,
        password: "Password123!",
        data: { name: "Maria", isActive: true },
      });
      received.length = 0;

      await t.nextly.forgotPassword({ email: STAFF });

      expect(received.map(message => message.to)).toEqual([[CATCH_ALL]]);
      expect(readable(received[0].data)).toContain(`To: ${STAFF}`);
    });

    it("a staging site with no catch-all address writes every email to the log, naming the staging site", async () => {
      const { t, received, lines } = await site(dialect, "staging");

      const result = await t.nextly.email.send(ORDER);

      expect(result.success).toBe(true);
      expect(received).toEqual([]);
      expect(lines.join("\n")).toContain(
        "[nextly/email] message written to the log (staging site):"
      );
    });

    it("a production site sends as addressed, copies included, whatever catch-all address is stored", async () => {
      const { t, received } = await site(dialect, "production");
      await setCatchAllAddress(
        t.getService("metaService") as unknown as MetaService,
        CATCH_ALL
      );

      const result = await t.nextly.email.send(ORDER);

      expect(result.success).toBe(true);
      expect(received.flatMap(message => message.to).sort()).toEqual([
        "alice@customer.example",
        "bob@customer.example",
        "carol@customer.example",
        "dan@customer.example",
      ]);
      expect(readable(received[0].data)).not.toContain("test inbox");
    });

    it('a staging site with no catch-all address raises no "Email isn\'t sending" for what it writes to the log, in production mode', async () => {
      const { t, received } = await site(dialect, "staging");
      // Taken by the log, as the rule says: what the check reads below.
      expect((await t.nextly.email.queue(ORDER)).state).toBe("sent");
      expect(received).toEqual([]);
      expect(await logged(t)).toBe(true);

      vi.stubEnv("NODE_ENV", "production");
      expect(await readEmailSending({ adapter: t.adapter })).toMatchObject({
        notSending: false,
      });
    });

    it("a staging site that sets its catch-all address later still raises nothing for what it wrote to the log before", async () => {
      const { t } = await site(dialect, "staging");
      // Taken by the log before the address is set: what the check reads.
      expect((await t.nextly.email.queue(ORDER)).state).toBe("sent");
      expect(await logged(t)).toBe(true);
      await setCatchAllAddress(
        t.getService("metaService") as unknown as MetaService,
        CATCH_ALL
      );

      vi.stubEnv("NODE_ENV", "production");
      expect(await readEmailSending({ adapter: t.adapter })).toMatchObject({
        notSending: false,
      });
    });

    it("a production site with no provider still reads what goes only to the log as not sending", async () => {
      const { t } = await site(dialect, "production", { provider: false });
      // Taken by the log for want of a provider: the same rows as above.
      expect((await t.nextly.email.queue(ORDER)).state).toBe("sent");
      expect(await logged(t)).toBe(true);

      vi.stubEnv("NODE_ENV", "production");
      expect(await readEmailSending({ adapter: t.adapter })).toMatchObject({
        notSending: true,
      });
    });
  }
);
