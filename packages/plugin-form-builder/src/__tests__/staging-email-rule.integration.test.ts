/**
 * A form's notifications on a staging site, on every dialect: they go through
 * core's email, so they follow the site's email rule like every other email.
 *
 * - With no test inbox set, a notification reaches no provider: staging
 *   writes it to the log.
 * - With the test inbox set (by a person who may change settings, through the
 *   site's own route), a notification goes to the test inbox alone, never to
 *   the address it names.
 *
 * The provider is a real one that records each message's recipients.
 */
import { defineEmailProvider, definePlugin } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FORM_SUBMISSION_TEMPLATE } from "../emails/starter-messages";
import { formBuilder } from "../plugin";

const TEAM = "team@harborcafe.com";
const TEST_INBOX = "qa@harborcafe.com";

/** Every message's recipients, as the provider took them. */
const received: string[][] = [];

const mailer = definePlugin({
  name: "@test/staging-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    emailProviders: [
      defineEmailProvider<Record<string, never>>({
        type: "staging-mailer",
        label: "Staging mailer",
        configFields: [],
        parseConfig: () => ({}),
        createAdapter: () => ({
          send: async (opts: { to: string | string[] }) => {
            received.push([opts.to].flat());
            return { success: true, messageId: `m-${received.length}` };
          },
        }),
      }),
    ],
  },
} as never);

let current: TestNextly | undefined;

afterEach(async () => {
  received.length = 0;
  const instance = current;
  current = undefined;
  await instance?.destroy();
  vi.unstubAllEnvs();
});

/** The part of the email template service a boot uses to seed owners' templates. */
interface TemplateOwners {
  configureOwnership(input: {
    plugins: Array<{ name: string; templates: readonly unknown[] }>;
  }): void;
  ensureBuiltInTemplates(): Promise<void>;
}

/** A staging site with the form builder, the provider as its default, and a form telling the team. */
async function stagingSite(dialect: TestDialect) {
  // Read once, at the site's first ask: before the boot, as a deploy sets it.
  vi.stubEnv("NEXTLY_ENV", "staging");
  const fb = formBuilder();
  current = await createTestNextly({
    dialect,
    plugins: [fb.plugin, mailer],
    seedPublic: true,
  });
  const t = current;
  const owners = t.getService(
    "emailTemplateService"
  ) as unknown as TemplateOwners;
  owners.configureOwnership({
    plugins: [
      {
        name: fb.plugin.name,
        templates: fb.plugin.contributes?.emailTemplates ?? [],
      },
    ],
  });
  await owners.ensureBuiltInTemplates();
  await t.nextly.emailProviders.create({
    data: {
      name: "Staging mailer",
      type: "staging-mailer",
      fromEmail: "hello@harborcafe.com",
      configuration: {},
      isDefault: true,
    },
  } as never);
  const form = await t.nextly.create({
    collection: "forms",
    data: {
      name: "Contact",
      slug: "contact",
      status: "published",
      fields: [{ type: "text", name: "message", label: "Message" }],
      notifications: [
        {
          id: "team",
          name: "Team",
          enabled: true,
          recipientType: "static",
          to: TEAM,
          cc: [],
          bcc: [],
          templateSlug: FORM_SUBMISSION_TEMPLATE,
        },
      ],
      settings: { honeypotEnabled: false },
    },
  });
  const submit = () =>
    t.nextly.create({
      collection: "form-submissions",
      data: {
        form: String(form.item.id),
        data: { message: "Table for four on Friday?" },
        status: "new",
        submittedAt: new Date(),
      },
    });
  return { t, submit };
}

/** Set the test inbox as a person who may change settings, through the site's route. */
async function setTestInbox(t: TestNextly, address: string): Promise<void> {
  const user = await t.nextly.users.create({
    email: "owner@harborcafe.com",
    password: "Password123!",
    data: { name: "Owner", isActive: true },
  });
  const permissions = await t.nextly.permissions.find({ limit: 1000 });
  const permissionIds = ["read-settings", "update-settings"].map(slug => {
    const found = permissions.items.find(item => item.slug === slug);
    if (found === undefined) throw new Error(`${slug} is not seeded`);
    return found.id;
  });
  const role = await t.nextly.roles.create({
    data: { name: "Settings", slug: "settings-owner", permissionIds },
  });
  await new ServiceContainer(t.adapter).userRoles.assignRoleToUser(
    user.item.id,
    role.item.id
  );
  const token = await signAccessToken(
    buildClaims({
      userId: user.item.id,
      email: "owner@harborcafe.com",
      name: "Owner",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  const params = ["environment", "test-inbox"];
  const response = await createDynamicHandlers().PATCH(
    new Request(`http://localhost/api/${params.join("/")}`, {
      method: "PATCH",
      headers: {
        cookie: `nextly_session=${token}`,
        origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify({ address }),
    }),
    { params: Promise.resolve({ params }) }
  );
  expect(response.status).toBe(200);
}

describe.each(getConfiguredTestDialects())(
  "a form's notifications on a staging site (%s)",
  (dialect: TestDialect) => {
    it("reach no provider while no test inbox is set: staging writes them to the log", async () => {
      const { submit } = await stagingSite(dialect);

      await submit();

      expect(received).toEqual([]);
    }, 60_000);

    it("go to the test inbox alone once one is set, never to the address they name", async () => {
      const { t, submit } = await stagingSite(dialect);
      await setTestInbox(t, TEST_INBOX);

      await submit();

      expect(received).toEqual([[TEST_INBOX]]);
    }, 60_000);
  }
);
