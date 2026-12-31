/**
 * An owned template with no row yet, as between an upgrade and the first
 * start that stores its owner's templates, or on a database that takes no
 * writes: a send uses the copy its running owner ships, on the engine it was
 * written for, and stores nothing. A template the site switched off has a
 * row and stays off; one can't be deleted, so none is brought back; and one
 * whose owner is removed or switched off has no copy to send. And a template
 * sent in place of another is off while that one is.
 * On every configured dialect.
 *
 * @module domains/email/__tests__/template-not-stored-yet.integration.test
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { container } from "../../../di/container";
import type { PluginEmailTemplate } from "../../../plugins/contributions";
import type { EmailTemplateService } from "../services/email-template-service";
import {
  ownershipFromConfig,
  sendSource,
  type TemplateOwnerRegistry,
} from "../template-ownership";

import {
  openTemplateStore,
  TEMPLATE_STORE_DIALECTS,
  type TemplateStore,
} from "./template-ownership-fixture";

const NOTE: PluginEmailTemplate = {
  slug: "shop-note",
  name: "Shop note",
  subject: "A note for {{name}}",
  htmlContent: "<p>{% if name %}Hello {{name}}{% endif %}</p>",
  useLayout: false,
  replyTo: "shop@example.com",
  carriesSecret: true,
};

/** Written for the engine that sends every brace but a variable's as text. */
const OLD_NOTE: PluginEmailTemplate = {
  ...NOTE,
  slug: "shop-old-note",
  engine: "legacy",
};

describe.each(TEMPLATE_STORE_DIALECTS.filter(({ url }) => url !== null))(
  "an owned template with no row ($dialect)",
  entry => {
    let store: TemplateStore;

    beforeAll(async () => {
      store = await openTemplateStore(entry);
    });
    afterAll(async () => {
      await store.close();
    });
    beforeEach(async () => {
      await store.clear();
    });

    /** A service whose running plugins are these, as a start leaves it before it stores anything. */
    function running(...templates: PluginEmailTemplate[]) {
      const service = store.newService();
      service.configureOwnership({ plugins: [{ name: "shop", templates }] });
      return service;
    }

    const rows = () =>
      store.query<{ slug: string }>(
        `SELECT ${store.q("slug")} FROM ${store.q("email_templates")}`
      );

    it("is sent as its owner ships it, and nothing is stored", async () => {
      const service = running(NOTE);

      const { template } = await service.resolveForSend(NOTE.slug);
      expect(template).toMatchObject({
        slug: NOTE.slug,
        subject: NOTE.subject,
        isActive: true,
        replyTo: "shop@example.com",
        carriesSecret: true,
        owner: { kind: "plugin", name: "shop" },
      });
      if (template === null) throw new Error("expected the shipped copy");
      expect(await service.renderStored(template, { name: "Dana" })).toEqual({
        subject: "A note for Dana",
        html: "<p>Hello Dana</p>",
        text: "Hello Dana",
      });
      expect(await rows()).toEqual([]);
    });

    it("renders on the engine its owner wrote it for", async () => {
      const service = running(OLD_NOTE);

      const { template } = await service.resolveForSend(OLD_NOTE.slug);
      if (template === null) throw new Error("expected the shipped copy");
      const { html } = await service.renderStored(template, { name: "Dana" });
      expect(html).toBe("<p>{% if name %}Hello Dana{% endif %}</p>");
    });

    it("reads the same from its shipped copy as from the row a start stores", async () => {
      const service = running(NOTE);
      const { template: shipped } = await service.resolveForSend(NOTE.slug);
      await service.ensureBuiltInTemplates();
      const { template: stored } = await service.resolveForSend(NOTE.slug);

      const { id: _a, createdAt: _b, updatedAt: _c, ...copy } = shipped ?? {};
      const { id, createdAt: _d, updatedAt: _e, ...row } = stored ?? {};
      expect(id).not.toContain(NOTE.slug);
      expect(copy).toEqual(row);
    });

    it("stays off once the site has switched it off", async () => {
      const service = running(NOTE);
      await service.ensureBuiltInTemplates();
      const stored = await service.getTemplateBySlug(NOTE.slug);
      await service.updateTemplate(String(stored?.id), { isActive: false });

      const { template, preferCode } = await service.resolveForSend(NOTE.slug);
      expect(template).toMatchObject({ id: stored?.id, isActive: false });
      expect(sendSource({ stored: template, preferCode, hasCode: false })).toBe(
        "none"
      );
    });

    it("can't be deleted once stored, so the shipped copy never brings one back", async () => {
      const service = running(NOTE);
      await service.ensureBuiltInTemplates();
      const stored = await service.getTemplateBySlug(NOTE.slug);

      await expect(
        service.deleteTemplate(String(stored?.id))
      ).rejects.toMatchObject({ code: "BUSINESS_RULE_VIOLATION" });
      expect((await service.resolveForSend(NOTE.slug)).template?.id).toBe(
        stored?.id
      );
    });

    it.each([
      ["removed from the site", []],
      [
        "switched off",
        [
          {
            name: "shop",
            enabled: false,
            contributes: { emailTemplates: [NOTE] },
          },
        ],
      ],
    ])("has no copy when its plugin is %s", async (_how, plugins) => {
      const service = store.newService();
      service.configureOwnership(
        ownershipFromConfig({ plugins } as unknown as Parameters<
          typeof ownershipFromConfig
        >[0])
      );

      expect(await service.resolveForSend(NOTE.slug)).toEqual({
        template: null,
        preferCode: true,
      });
    });

    const SHORT: PluginEmailTemplate = {
      ...NOTE,
      slug: "shop-note-short",
      sentInPlaceOf: NOTE.slug,
    };

    /** Both stored by an earlier start, and the first since switched off by the site. */
    async function firstSwitchedOff(): Promise<void> {
      const earlier = running(NOTE, SHORT);
      await earlier.ensureBuiltInTemplates();
      const first = await earlier.getTemplateBySlug(NOTE.slug);
      await earlier.updateTemplate(String(first?.id), { isActive: false });
    }

    /** Why the brand settings don't reach the short one, as the admin says it. */
    const shortReach = async (service: EmailTemplateService) =>
      (await service.brandReach()).find(({ slug }) => slug === SHORT.slug)
        ?.reason;

    it("is off while the one it is sent in place of is, stored or not", async () => {
      const service = running(NOTE, SHORT);
      const isOn = async () => {
        const { template } = await service.resolveForSend(SHORT.slug);
        return template?.isActive;
      };
      const set = async (slug: string, isActive: boolean) => {
        const row = await service.getTemplateBySlug(slug);
        await service.updateTemplate(String(row?.id), { isActive });
      };
      // Neither is stored yet.
      expect(await isOn()).toBe(true);

      await service.ensureBuiltInTemplates();
      expect(await isOn()).toBe(true);
      await set(NOTE.slug, false);
      expect(await isOn()).toBe(false);
      // The row of the short one gone, its shipped copy is off as well.
      await store.exec(
        `DELETE FROM ${store.q("email_templates")} WHERE ${store.q("slug")} = ?`,
        [SHORT.slug]
      );
      expect(await isOn()).toBe(false);

      await service.ensureBuiltInTemplates();
      await set(NOTE.slug, true);
      expect(await isOn()).toBe(true);
      // And its own switch is still its own.
      await set(SHORT.slug, false);
      expect(await isOn()).toBe(false);
      expect((await service.resolveForSend(NOTE.slug)).template?.isActive).toBe(
        true
      );
    });

    it("follows the other's switch before this process has registered its owners", async () => {
      await firstSwitchedOff();

      container.registerSingleton("config", () => ({
        plugins: [
          { name: "shop", contributes: { emailTemplates: [NOTE, SHORT] } },
        ],
      }));
      try {
        // A new process's service each time, with nothing registered yet.
        expect(
          (await store.newService().resolveForSend(SHORT.slug)).template
        ).toMatchObject({ slug: SHORT.slug, isActive: false });
        expect(await shortReach(store.newService())).toBe("inactive");
      } finally {
        container.clear();
      }
    });

    it("is not sent at all while nobody can say which plugins run, and is once they can", async () => {
      await firstSwitchedOff();
      const service = store.newService();

      await expect(service.resolveForSend(SHORT.slug)).rejects.toMatchObject({
        code: "INTERNAL_ERROR",
      });

      service.configureOwnership({
        plugins: [{ name: "shop", templates: [NOTE, SHORT] }],
      });
      expect(
        (await service.resolveForSend(SHORT.slug)).template?.isActive
      ).toBe(false);
    });

    it("follows the switch its owner ships the other with, while that one is not stored", async () => {
      const service = running(NOTE, SHORT);
      // No plugin can ship a template switched off yet, so its default is
      // set here as one that could would leave it.
      const { owned } = (
        service as unknown as { registry: TemplateOwnerRegistry }
      ).registry;
      const first = owned.get(NOTE.slug);
      if (first === undefined) throw new Error("expected the template");
      first.defaults.isActive = false;

      expect(
        (await service.resolveForSend(SHORT.slug)).template?.isActive
      ).toBe(false);

      // Nor does the admin say otherwise, once the short one alone is stored.
      await service.ensureBuiltInTemplates();
      await store.exec(
        `DELETE FROM ${store.q("email_templates")} WHERE ${store.q("slug")} = ?`,
        [NOTE.slug]
      );
      expect(await shortReach(service)).toBe("inactive");
    });

    it("still gives way to the site's code version", async () => {
      const service = store.newService();
      service.configureOwnership({
        plugins: [],
        codeTemplates: {
          welcome: () => ({ subject: "Hi", html: "<p>Hi</p>" }),
        },
      });

      const { template, preferCode } = await service.resolveForSend("welcome");
      expect(template?.slug).toBe("welcome");
      expect(sendSource({ stored: template, preferCode, hasCode: true })).toBe(
        "code"
      );
    });
  }
);
