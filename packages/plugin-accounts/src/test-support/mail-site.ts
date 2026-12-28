import {
  defineEmailProvider,
  definePlugin,
  type PluginContext,
  type PluginEmailTemplate,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { runJobsPass } from "nextly";

import { accounts } from "../plugin";
import { SEND_EMAIL_JOB } from "../wiring/jobs";

import { TEST_ORIGIN } from "./boot";

/** What one send handed the provider: the template's rendered email. */
export interface Send {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** The part of the email template service a start uses to store owners' templates. */
interface TemplateOwners {
  configureOwnership(input: {
    plugins: Array<{ name: string; templates: readonly PluginEmailTemplate[] }>;
  }): void;
  ensureBuiltInTemplates(): Promise<void>;
}

/** What a test watches of a site that sends email: each send, and every line logged. */
export interface MailWatch {
  sends: Send[];
  /** How the provider answers each send in turn: sent, or a thrown error that echoes the email. */
  answers: Array<"sent" | "throws">;
  /** Every line logged, by core, the plugin or the console. */
  logged: string[];
}

/** A logger that keeps every line, with its context, as text. */
function keepingLogger(logged: string[], prefix: string) {
  const keep =
    (level: string) => (message: string, meta?: Record<string, unknown>) => {
      logged.push(
        `${prefix} ${level} ${message} ${JSON.stringify(meta ?? {})}`
      );
    };
  return {
    debug: keep("debug"),
    info: keep("info"),
    warn: keep("warn"),
    error: keep("error"),
  };
}

/**
 * A provider that hands the test each email, and fails when told to with
 * an error, and a cause, that quote the email's link back, as a provider
 * refusing a link might.
 */
function echoingMailer(watch: MailWatch) {
  return definePlugin({
    name: "echoing-mailer",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      emailProviders: [
        defineEmailProvider({
          type: "echoing-mailer",
          label: "Echoing Mailer",
          configFields: [],
          parseConfig: () => ({}),
          createAdapter: () => ({
            send: ({ to, subject, html, text }) => {
              watch.sends.push({
                to,
                subject,
                html,
                text: text ?? "",
              });
              const link = /href="([^"]+)"/.exec(html)?.[1] ?? "";
              if ((watch.answers.shift() ?? "sent") === "throws")
                return Promise.reject(
                  new Error(`The provider refused ${link}`, {
                    cause: new Error(`It could not take ${link}`),
                  })
                );
              return Promise.resolve({
                success: true,
                messageId: "<sent@echo.example>",
              });
            },
          }),
        }),
      ],
    },
  });
}

/**
 * Boots the plugin as a site that sends email runs it: on core's own
 * secrets, job runner and email service, its templates stored, the echoing
 * provider the default. The plugin's context is the one core built, but for
 * its logger, which keeps every line. Destroy `nextly` after each test.
 */
export async function bootMailSite(
  dialect: TestDialect,
  watch: MailWatch
): Promise<{ ctx: PluginContext; nextly: TestNextly }> {
  const plugin = accounts({ origin: TEST_ORIGIN });
  let captured: PluginContext | undefined;
  const nextly = await createTestNextly({
    dialect,
    logger: keepingLogger(watch.logged, "core"),
    plugins: [
      echoingMailer(watch),
      {
        ...plugin,
        init: async (ctx: PluginContext) => {
          const watched = Object.create(ctx, {
            logger: { value: keepingLogger(watch.logged, "plugin") },
          }) as PluginContext;
          await plugin.init?.(watched);
          captured = watched;
        },
      },
    ],
  });
  if (captured === undefined) {
    await nextly.destroy();
    throw new Error("the plugin did not start");
  }
  // What a real start does after boot, which the test instance does not:
  // store the plugin's own templates, read from its contributions.
  const owners = nextly.getService(
    "emailTemplateService"
  ) as unknown as TemplateOwners;
  owners.configureOwnership({
    plugins: [
      {
        name: plugin.name,
        templates: plugin.contributes?.emailTemplates ?? [],
      },
    ],
  });
  await owners.ensureBuiltInTemplates();
  await nextly.nextly.emailProviders.create({
    data: {
      name: "Echoing",
      type: "echoing-mailer",
      fromEmail: "site@shop.example.com",
      configuration: {},
      isDefault: true,
    },
  });

  return { ctx: captured, nextly };
}

/** One pass of core's job runner, at `offsetMs` past now, keeping every finished row. */
export async function runJobs(nextly: TestNextly, offsetMs = 0): Promise<void> {
  // The site's own registry, which the test instance's typed services leave out.
  const services = nextly as unknown as {
    getService(name: string): Parameters<typeof runJobsPass>[1];
  };
  await runJobsPass(nextly.adapter, services.getService("jobRegistry"), {
    now: () => new Date(Date.now() + offsetMs),
    retentionMs: null,
    maxDurationMs: 10_000,
  });
}

/**
 * The plugin's email jobs, and every column of every row of the jobs
 * table, whatever its job, as text.
 */
export async function emailJobs(
  nextly: TestNextly
): Promise<{ rows: Record<string, unknown>[]; text: string }> {
  const all = await nextly.adapter.select<Record<string, unknown>>(
    "nextly_jobs",
    {}
  );
  return {
    rows: all.filter(row => row.slug === SEND_EMAIL_JOB),
    text: JSON.stringify(all),
  };
}

/** Every delivery record, every column, as text, and the failed ones. */
export async function deliveries(
  nextly: TestNextly
): Promise<{ failed: Record<string, unknown>[]; text: string }> {
  const all = await nextly.adapter.select<Record<string, unknown>>(
    "email_deliveries",
    {}
  );
  return {
    failed: all.filter(row => row.status === "failed"),
    text: JSON.stringify(all),
  };
}

/** The token the first link in an email's body carries. */
export function tokenInBody(html: string): string {
  return tokenIn(/href="([^"]+)"/.exec(html)?.[1]);
}

/** The token a link carries. */
export function tokenIn(link: unknown): string {
  const token = new URL(String(link)).searchParams.get("token");
  if (token === null || token.length < 20)
    throw new Error(`no token in ${String(link)}`);
  return token;
}
