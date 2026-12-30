/**
 * The forms plugin's provider, with the plugin's reads stood in for: what it
 * lists, how it describes a form for the public and for an author, and how
 * a native post's answers reach the same `submitForm` the JSON address calls.
 *
 * Against a real database, through the page builder's receiver:
 * `__tests__/form-provider.integration.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const submitForm = vi.hoisted(() => vi.fn());
vi.mock("../handlers/submit-form", () => ({ submitForm }));

import { formBuilder } from "../plugin";

import { BOT_CHECK_SCRIPT_PATH } from "./bot-check-script";
import { FORMS_PROVIDER_ID, formsProvider } from "./provider";

afterEach(() => {
  submitForm.mockReset();
});

const CONTACT = {
  id: "f1",
  name: "Contact",
  slug: "contact",
  status: "published",
  fields: [
    { type: "email", name: "email", label: "Email", required: true },
    { type: "checkbox", name: "updates", label: "Send me updates" },
    {
      type: "select",
      name: "topics",
      label: "Topics",
      allowMultiple: true,
      options: [
        { value: "sales", label: "Sales" },
        { value: "help", label: "Help" },
      ],
    },
  ],
  settings: {
    submitButtonText: "Ask us",
    confirmationType: "message",
    successMessage: "<p>Thanks &amp; <b>welcome</b>!</p>",
  },
};

/** A provider over forms `rows`, recording each read and who it was read as. */
function provider(
  rows: Record<string, unknown>[],
  options: Parameters<typeof formBuilder>[0] = {},
  overrides: Record<string, unknown> = {}
) {
  const reads: { where?: unknown; access: unknown }[] = [];
  const count = vi.fn(async () => 0);
  const context = {
    self: {
      name: "@nextlyhq/plugin-form-builder",
      collections: {},
      singles: {},
    },
    services: {
      collections: {
        listEntries: vi.fn(
          async (
            _collection: string,
            query: {
              where?: { id?: { equals?: string } };
              pagination?: { limit?: number; page?: number };
            },
            access: unknown
          ) => {
            reads.push({ where: query.where, access });
            const id = query.where?.id?.equals;
            const found = rows.filter(row => id === undefined || row.id === id);
            const limit = query.pagination?.limit ?? found.length;
            const page = query.pagination?.page ?? 1;
            const offset = (page - 1) * limit;
            return {
              data: found.slice(offset, offset + limit),
              pagination: {
                total: found.length,
                limit,
                offset,
                hasMore: offset + limit < found.length,
              },
            };
          }
        ),
      },
      ownCollections: { count },
    },
    // A site whose visitors' files a private storage keeps.
    files: { storageOf: () => ({ local: false }) },
    ...overrides,
  };
  const { config } = formBuilder(options);
  return {
    forms: formsProvider({ config, context: () => context as never }),
    reads,
    counted: () => count.mock.calls.length,
  };
}

const PUBLIC = { access: { as: "public" as const } };

describe("the forms plugin as a provider", () => {
  it("is offered as Forms", () => {
    const { forms } = provider([]);
    expect(forms.id).toBe(FORMS_PROVIDER_ID);
    expect(forms.label).toBe("Forms");
  });

  it("lists its forms with their state and where each is edited, read as the author", async () => {
    const author = { as: "user" as const, user: { id: "u1" } as never };
    const { forms, reads } = provider([
      CONTACT,
      { id: "f2", name: "Draft", slug: "draft", status: "draft" },
      { id: "f3", name: "Old", slug: "old", status: "closed" },
    ]);
    expect(await forms.list(author)).toEqual([
      {
        ref: "f1",
        title: "Contact",
        state: "published",
        editHref: "/admin/collections/forms/f1",
      },
      {
        ref: "f2",
        title: "Draft",
        state: "draft",
        editHref: "/admin/collections/forms/f2",
      },
      {
        ref: "f3",
        title: "Old",
        state: "closed",
        editHref: "/admin/collections/forms/f3",
      },
    ]);
    expect(reads[0]?.access).toBe(author);
  });

  it("lists every form, however many pages of them there are", async () => {
    const many = Array.from({ length: 450 }, (_, index) => ({
      id: `f${index}`,
      name: `Form ${index}`,
      slug: `form-${index}`,
      status: "published",
    }));
    const { forms } = provider(many);
    const listed = await forms.list({
      as: "user",
      user: { id: "u1" } as never,
    });
    expect(listed).toHaveLength(450);
    expect(listed.at(-1)?.ref).toBe("f449");
  });

  it("lists forms with a submission limit without counting each one", async () => {
    const limited = Array.from({ length: 30 }, (_, index) => ({
      id: `f${index}`,
      name: `Form ${index}`,
      slug: `form-${index}`,
      status: "published",
      settings: { submissionLimit: 5 },
    }));
    const { forms, counted } = provider(limited);
    await forms.list({ as: "user", user: { id: "u1" } as never });
    // One read per form is the N+1 the listing must not make.
    expect(counted()).toBe(0);
  });

  it("reads a form in the language asked, as the services take it", async () => {
    const { forms, reads } = provider([CONTACT]);
    await forms.describe("f1", { access: { as: "public" }, locale: "fr" });
    expect(reads[0]?.access).toEqual({ as: "public", locale: "fr" });
  });

  it("describes a form for the public, its button and own message as plain words", async () => {
    const { forms, reads } = provider([CONTACT]);
    const described = await forms.describe("f1", PUBLIC);
    expect(described).toEqual({
      ref: "f1",
      title: "Contact",
      fields: [
        { name: "email", label: "Email", kind: "email", required: true },
        { name: "updates", label: "Send me updates", kind: "checkbox" },
        {
          name: "topics",
          label: "Topics",
          kind: "checkbox",
          options: [
            { value: "sales", label: "Sales" },
            { value: "help", label: "Help" },
          ],
        },
      ],
      submitText: "Ask us",
      afterSending: { kind: "message", message: "Thanks & welcome !" },
      encoding: "urlencoded",
      // Read with no language: the words the block writes itself, in English.
      words: {
        choose: "Choose…",
        required: "required",
        requiredNote: "Required",
        sent: "Thank you for your submission!",
        invalid:
          "Some answers weren't accepted. Please check them and send again.",
        closed: "This form isn't taking answers right now.",
        error: "Something went wrong. Please try again.",
        refused: "Please check this answer.",
      },
    });
    expect(reads[0]).toEqual({
      where: { id: { equals: "f1" } },
      access: PUBLIC.access,
    });
  });

  describe("in the page's language", () => {
    /** A form whose author wrote no button words, with an Other choice. */
    const UNWORDED = {
      ...CONTACT,
      settings: {},
      fields: [
        {
          name: "topic",
          label: "Sujet",
          type: "radio",
          options: [{ label: "Ventes", value: "sales" }],
          otherChoice: {},
        },
        {
          name: "days",
          label: "Jours",
          type: "select",
          allowMultiple: true,
          required: true,
          options: [{ label: "Lundi", value: "mon" }],
        },
      ],
    };

    it("gives the words its author did not write in that language", async () => {
      const { forms } = provider([UNWORDED]);
      const described = await forms.describe("f1", { ...PUBLIC, locale: "fr" });
      if ("unavailable" in described) throw new Error("described as gone");
      expect(described.submitText).toBe("Envoyer");
      expect(described.words?.choose).toBe("Sélectionnez…");
      expect(described.words?.requiredNote).toBe("Obligatoire");
      expect(described.fields[0]?.other?.label).toBe("Autre");
      expect(described.fields[0]?.other?.placeholder).toBe("Veuillez préciser");
    });

    it("gives each choice field the reason the server may refuse it for", async () => {
      const { forms } = provider([UNWORDED]);
      const described = await forms.describe("f1", { ...PUBLIC, locale: "fr" });
      if ("unavailable" in described) throw new Error("described as gone");
      expect(described.fields.map(field => field.refusal)).toEqual([
        "Veuillez préciser votre autre réponse.",
        "Veuillez sélectionner au moins une option.",
      ]);
    });

    it("takes the site's own words first", async () => {
      const { forms } = provider([UNWORDED], {
        words: { "fr-CA": { submit: "Soumettre" } },
      });
      const described = await forms.describe("f1", {
        ...PUBLIC,
        locale: "fr-CA",
      });
      if ("unavailable" in described) throw new Error("described as gone");
      expect(described.submitText).toBe("Soumettre");
      // The rest from the plugin's own, by the base language.
      expect(described.words?.choose).toBe("Sélectionnez…");
    });

    it("thanks a visitor in that language where its author wrote no message", async () => {
      const { forms } = provider([
        { ...UNWORDED, settings: {} },
        { ...UNWORDED, id: "f2", settings: { successMessage: "Merci !" } },
        // The older spelling of the same setting.
        { ...UNWORDED, id: "f3", settings: { confirmationMessage: "Bravo !" } },
      ]);
      const messageOf = async (ref: string, locale?: string) => {
        const described = await forms.describe(ref, {
          ...PUBLIC,
          ...(locale === undefined ? {} : { locale }),
        });
        if ("unavailable" in described) throw new Error("described as gone");
        return described.afterSending;
      };
      expect(await messageOf("f1", "fr")).toEqual({
        kind: "message",
        message: "Merci pour votre envoi !",
      });
      // English as it always read.
      expect(await messageOf("f1")).toEqual({
        kind: "message",
        message: "Thank you for your submission!",
      });
      expect(await messageOf("f2", "fr")).toEqual({
        kind: "message",
        message: "Merci !",
      });
      expect(await messageOf("f3", "fr")).toEqual({
        kind: "message",
        message: "Bravo !",
      });
    });

    it("reads the English defaults the Form Builder saves as no words of the author's", async () => {
      // What the builder stores for a form whose author changed neither.
      const { forms } = provider([
        {
          ...UNWORDED,
          settings: {
            confirmationType: "message",
            submitButtonText: "Submit",
            successMessage: "Thank you for your submission!",
          },
        },
      ]);
      const described = await forms.describe("f1", { ...PUBLIC, locale: "fr" });
      if ("unavailable" in described) throw new Error("described as gone");
      expect(described.submitText).toBe("Envoyer");
      expect(described.afterSending).toEqual({
        kind: "message",
        message: "Merci pour votre envoi !",
      });
    });

    it("reads a page with no language in the site's default language", async () => {
      // A site whose default language is French: its default pages name none.
      const { forms } = provider(
        [UNWORDED],
        {},
        {
          publicAddresses: { defaultLanguage: async () => "fr" },
        }
      );
      const described = await forms.describe("f1", PUBLIC);
      if ("unavailable" in described) throw new Error("described as gone");
      expect(described.submitText).toBe("Envoyer");
    });

    it("takes the site's English words on a site with no languages", async () => {
      const { forms } = provider(
        [UNWORDED],
        { words: { en: { submit: "Ask us" } } },
        {
          publicAddresses: { defaultLanguage: async () => "en" },
        }
      );
      const described = await forms.describe("f1", PUBLIC);
      if ("unavailable" in described) throw new Error("described as gone");
      expect(described.submitText).toBe("Ask us");
    });

    it("gives a required radio list offering Other no reason of its own", async () => {
      const { forms } = provider([
        {
          ...UNWORDED,
          fields: [{ ...UNWORDED.fields[0], required: true }],
        },
      ]);
      const described = await forms.describe("f1", { ...PUBLIC, locale: "fr" });
      if ("unavailable" in described) throw new Error("described as gone");
      // Nothing picked, or Other picked and left empty: the form's general
      // words, not one reason that may be the wrong one.
      expect(described.fields[0]?.refusal).toBeUndefined();
      expect(described.words?.refused).toBe("Veuillez vérifier cette réponse.");
    });

    it("says a closed form is closed in that language where its author wrote nothing", async () => {
      const { forms } = provider([
        {
          ...UNWORDED,
          status: "closed",
          wentLiveAt: "2026-11-01T00:00:00.000Z",
        },
      ]);
      expect(await forms.describe("f1", { ...PUBLIC, locale: "de" })).toEqual({
        unavailable: "closed",
        message: "Dieses Formular nimmt derzeit keine Antworten an.",
      });
    });
  });

  it("follows the form's own redirect", async () => {
    const { forms } = provider([
      {
        ...CONTACT,
        settings: { confirmationType: "redirect", redirectUrl: "/thanks" },
      },
    ]);
    expect(
      (await forms.describe("f1", PUBLIC)) as { afterSending?: unknown }
    ).toMatchObject({ afterSending: { kind: "page", href: "/thanks" } });
  });

  it("answers a closed form with its own message, and a draft or gone one as missing", async () => {
    const { forms } = provider([
      {
        ...CONTACT,
        status: "closed",
        wentLiveAt: "2026-11-01T00:00:00.000Z",
        closedMessage: "<p>Closed for now.</p>",
      },
      { id: "f2", name: "Draft", slug: "draft", status: "draft" },
    ]);
    expect(await forms.describe("f1", PUBLIC)).toEqual({
      unavailable: "closed",
      message: "Closed for now.",
    });
    expect(await forms.describe("f2", PUBLIC)).toEqual({
      unavailable: "missing",
    });
    expect(await forms.describe("nope", PUBLIC)).toEqual({
      unavailable: "missing",
    });
  });

  it("describes a draft to its author, for the canvas", async () => {
    const { forms } = provider([
      { id: "f2", name: "Draft", slug: "draft", status: "draft" },
    ]);
    const described = await forms.describe("f2", {
      access: { as: "user", user: { id: "u1" } as never },
    });
    expect(described).toMatchObject({ ref: "f2", title: "Draft" });
  });

  it("declares its bot check as the script the form needs, with the answer it fills", async () => {
    const { forms } = provider(
      [{ ...CONTACT, settings: { botCheck: "turnstile" } }],
      {
        spamProtection: {
          turnstile: { enabled: true, siteKey: "site-1", secretKey: "secret" },
        },
      }
    );
    const described = (await forms.describe("f1", PUBLIC)) as unknown as {
      script?: unknown;
      fields: { name: string; kind: string; provider?: unknown }[];
    };
    expect(described.script).toEqual({
      module: `/admin/api/plugins/@nextlyhq/plugin-form-builder${BOT_CHECK_SCRIPT_PATH}`,
      reason:
        "Draws the form's bot check and its browser token, uploads its files as they are picked, orders and counts its choices, fills hidden fields from the page, and shows, hides and requires its conditional fields as they are answered.",
    });
    expect(described.fields.at(-1)).toEqual({
      name: "cf-turnstile-response",
      label: "Bot check",
      kind: "hidden",
      // The page leaves the script an empty room after the field to draw in.
      scriptRoom: true,
      provider: {
        "forms-bot-check": "turnstile",
        "forms-site-key": "site-1",
        // What the script says when the check can't finish, in the page's
        // language (the built-in English here).
        "forms-bot-check-failed":
          "The spam check couldn't finish, so nothing was sent. Try again.",
        "forms-bot-check-retry": "Try again",
      },
    });
    // The secret never reaches the description.
    expect(JSON.stringify(described)).not.toContain("secret");
  });

  it("carries the browser's token for one response per browser, with the script that makes it", async () => {
    const { forms } = provider([
      { ...CONTACT, settings: { oneResponse: "browser" } },
    ]);
    const described = (await forms.describe("f1", PUBLIC)) as unknown as {
      script?: { module: string };
      fields: { name: string; kind: string; provider?: unknown }[];
    };
    expect(described.fields.at(-1)).toEqual({
      name: "nextly-browser-token",
      label: "Browser token",
      kind: "hidden",
      provider: { "forms-browser-token": "" },
    });
    expect(described.script?.module).toBe(
      `/admin/api/plugins/@nextlyhq/plugin-form-builder${BOT_CHECK_SCRIPT_PATH}`
    );
  });

  it("asks for its script on a form with a file field, which then uploads each file as it is picked", async () => {
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          ...CONTACT.fields,
          { type: "file", name: "cv", label: "CV", multiple: true },
        ],
      },
    ]);
    const described = (await forms.describe("f1", PUBLIC)) as unknown as {
      script?: { module: string };
      fields: { name: string; kind: string; provider?: unknown }[];
    };
    expect(described.script?.module).toBe(
      `/admin/api/plugins/@nextlyhq/plugin-form-builder${BOT_CHECK_SCRIPT_PATH}`
    );
    // The address its files go to as they are picked, with the limits it
    // judges them by first: the plain post still carries the file without it.
    const cv = described.fields.find(field => field.name === "cv") as {
      kind: string;
      maxSize?: number;
      maxFiles?: number;
      provider?: Record<string, string>;
    };
    expect(cv.kind).toBe("file");
    expect(cv.provider).toEqual({
      "forms-upload": "/admin/api/forms/contact/upload",
      "forms-max-size": String(cv.maxSize),
      "forms-max-files": String(cv.maxFiles),
      // The plugin's own limit, as the field sets none.
      "forms-size-message":
        "This file is too large. Please choose one up to 10 MB.",
    });
    expect(cv.maxSize).toBeGreaterThan(0);
    expect(cv.maxFiles).toBeGreaterThan(1);
  });

  it("gives a file field the words the server refuses a larger file with, naming its limit in the page's language", async () => {
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          {
            type: "file",
            name: "cv",
            label: "CV",
            maxFileSize: 4 * 1024 * 1024,
          },
        ],
      },
    ]);
    const described = (await forms.describe("f1", {
      ...PUBLIC,
      locale: "fr",
    })) as unknown as {
      fields: { name: string; provider?: Record<string, string> }[];
    };
    expect(described.fields[0]?.provider?.["forms-size-message"]).toBe(
      "Ce fichier est trop volumineux. Veuillez choisir un fichier de 4 MB maximum."
    );
  });

  it("names the page's language on a file field's upload address, so a refusal there is in it too", async () => {
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [{ type: "file", name: "cv", label: "CV" }],
      },
    ]);
    const described = (await forms.describe("f1", {
      ...PUBLIC,
      locale: "fr-CA",
    })) as unknown as {
      fields: { name: string; provider?: Record<string, string> }[];
    };
    expect(described.fields[0]?.provider?.["forms-upload"]).toBe(
      "/admin/api/forms/contact/upload?locale=fr-CA"
    );
  });

  it("leaves a file field plain, with no script, where the site cannot keep visitors' files private", async () => {
    const { forms } = provider(
      [
        {
          ...CONTACT,
          fields: [
            ...CONTACT.fields,
            { type: "file", name: "cv", label: "CV" },
          ],
        },
      ],
      {},
      { files: undefined }
    );
    const described = (await forms.describe("f1", PUBLIC)) as unknown as {
      fields: { name: string; provider?: Record<string, string> }[];
    };
    // Posted with the form, which says in plain words why it refuses it.
    expect(described).not.toHaveProperty("script");
    expect(
      described.fields.find(field => field.name === "cv")?.provider?.[
        "forms-upload"
      ]
    ).toBeUndefined();
  });

  it("needs no script for a form without a bot check", async () => {
    const { forms } = provider([CONTACT]);
    expect(await forms.describe("f1", PUBLIC)).not.toHaveProperty("script");
  });
});

describe("the tags a form's pages are kept under", () => {
  it("are the form's own entry tag, which every write to the form expires, and the saved words' tag", () => {
    const { forms } = provider([CONTACT]);
    expect(forms.cacheTags?.("f1")).toEqual([
      "nextly:forms:id:f1",
      "nextly:@plugin:@nextlyhq/plugin-form-builder:visitor-words",
    ]);
  });

  it("follow the forms collection where the site renamed it", () => {
    const { forms } = provider([CONTACT], {
      formOverrides: { slug: "enquiries" },
    });
    expect(forms.cacheTags?.("f1")?.[0]).toBe("nextly:enquiries:id:f1");
  });

  it("name nothing for a blank reference, which no write expires", () => {
    const { forms } = provider([CONTACT]);
    expect(forms.cacheTags?.(" ")).toEqual([]);
  });
});

describe("a native post, accepted", () => {
  const post = (answers: [string, string[]][]) => ({
    answers: new Map(answers),
    request: new Request(
      "https://site.example/admin/api/plugins/x/forms/send",
      {
        method: "POST",
        headers: {
          "user-agent": "Browser/1",
          referer: "https://site.example/contact",
        },
      }
    ),
  });

  it("refuses a file larger than its field takes, naming the limit in the post's language", async () => {
    const FOUR_MB = 4 * 1024 * 1024;
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          { type: "file", name: "cv", label: "CV", maxFileSize: FOUR_MB },
        ],
      },
    ]);
    const big = new File([new Uint8Array(FOUR_MB + 1)], "cv.pdf", {
      type: "application/pdf",
    });
    const result = await forms.accept("f1", {
      ...post([]),
      files: new Map([["cv", [big]]]),
      locale: "it",
    });
    expect(result).toEqual({
      kind: "invalid",
      issues: [
        {
          field: "cv",
          message:
            "Questo file è troppo grande. Seleziona un file fino a 4 MB.",
        },
      ],
    });
    expect(submitForm).not.toHaveBeenCalled();
  });

  it("is handed to submitForm as the JSON address hands it, as the public", async () => {
    submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
    const { forms } = provider([CONTACT]);
    const sent = post([
      ["email", ["ada@example.com"]],
      ["updates", ["yes"]],
      ["topics", ["sales", "help"]],
    ]);
    expect(await forms.accept("f1", sent)).toEqual({ kind: "sent" });
    const [options, context] = submitForm.mock.calls[0] ?? [];
    expect(options).toMatchObject({
      formSlug: "contact",
      data: {
        email: "ada@example.com",
        // A ticked box as the plugin reads one, and every chosen topic.
        updates: "on",
        topics: ["sales", "help"],
      },
      request: sent.request,
      access: { as: "public" },
      metadata: {
        userAgent: "Browser/1",
        page: "https://site.example/contact",
      },
    });
    expect(context.pluginConfig.formOverrides.slug).toBe("forms");
  });

  it("sends every file a file field's answer names, as the page's script uploaded them", async () => {
    submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          ...CONTACT.fields,
          { type: "file", name: "cv", label: "CV", multiple: true },
        ],
      },
    ]);
    await forms.accept(
      "f1",
      post([
        ["email", ["a@b.co"]],
        ["cv", ["file-1", "file-2"]],
      ])
    );
    expect(submitForm.mock.calls[0]?.[0].data).toMatchObject({
      cv: ["file-1", "file-2"],
    });
  });

  it("sends a hidden field's own value, from the stored form", async () => {
    submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          ...CONTACT.fields,
          {
            type: "hidden",
            name: "source",
            label: "Source",
            defaultValue: "website",
          },
        ],
      },
    ]);
    await forms.accept("f1", post([["email", ["a@b.co"]]]));
    expect(submitForm.mock.calls[0]?.[0].data).toMatchObject({
      email: "a@b.co",
      source: "website",
    });
  });

  it("keeps a fixed hidden field's own value, whatever a post sends for it", async () => {
    submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          ...CONTACT.fields,
          {
            type: "hidden",
            name: "source",
            label: "Source",
            defaultValue: "website",
          },
        ],
      },
    ]);
    await forms.accept(
      "f1",
      post([
        ["email", ["a@b.co"]],
        ["source", ["forged"]],
      ])
    );
    expect(submitForm.mock.calls[0]?.[0].data).toMatchObject({
      source: "website",
    });
  });

  it("sends nothing for a fixed hidden field with no value, whatever a post sends for it", async () => {
    submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          ...CONTACT.fields,
          { type: "hidden", name: "source", label: "Source" },
        ],
      },
    ]);
    await forms.accept(
      "f1",
      post([
        ["email", ["a@b.co"]],
        ["source", ["forged"]],
      ])
    );
    expect(submitForm.mock.calls[0]?.[0].data).not.toHaveProperty("source");
  });

  it("cuts a filled value at whole characters, never inside one", async () => {
    submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          ...CONTACT.fields,
          {
            type: "hidden",
            name: "campaign",
            label: "Campaign",
            prefill: { source: "query", param: "utm_campaign" },
          },
        ],
      },
    ]);
    // 1,999 letters, then emoji: each is two UTF-16 units, one character.
    await forms.accept(
      "f1",
      post([
        ["email", ["a@b.co"]],
        ["campaign", [`${"x".repeat(1999)}${"😀".repeat(3)}`]],
      ])
    );
    expect(submitForm.mock.calls[0]?.[0].data.campaign).toBe(
      `${"x".repeat(1999)}😀`
    );
  });

  it("takes what the page filled into a hidden field filled from the page, its own value where it filled none", async () => {
    submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          ...CONTACT.fields,
          {
            type: "hidden",
            name: "campaign",
            label: "Campaign",
            defaultValue: "none",
            prefill: { source: "query", param: "utm_campaign" },
          },
        ],
      },
    ]);
    await forms.accept(
      "f1",
      post([
        ["email", ["a@b.co"]],
        ["campaign", ["spring-sale"]],
      ])
    );
    await forms.accept("f1", post([["email", ["a@b.co"]]]));
    // A value past the most a filled field keeps is cut to it.
    await forms.accept(
      "f1",
      post([
        ["email", ["a@b.co"]],
        ["campaign", ["x".repeat(5000)]],
      ])
    );
    expect(submitForm.mock.calls[0]?.[0].data).toMatchObject({
      campaign: "spring-sale",
    });
    expect(submitForm.mock.calls[1]?.[0].data).toMatchObject({
      campaign: "none",
    });
    expect(submitForm.mock.calls[2]?.[0].data.campaign).toBe("x".repeat(2000));
  });

  it("describes a hidden field filled from the page, with the script that fills it", async () => {
    const { forms } = provider([
      {
        ...CONTACT,
        fields: [
          ...CONTACT.fields,
          {
            type: "hidden",
            name: "campaign",
            label: "Campaign",
            prefill: { source: "query", param: "utm_campaign" },
          },
          {
            type: "hidden",
            name: "page",
            label: "Page",
            prefill: { source: "path" },
          },
        ],
      },
    ]);
    const described = await forms.describe("f1", PUBLIC);
    if (!("fields" in described)) throw new Error("the form is described");
    expect(described.script?.module).toBe(
      `/admin/api/plugins/@nextlyhq/plugin-form-builder${BOT_CHECK_SCRIPT_PATH}`
    );
    expect(described.fields.find(f => f.name === "campaign")).toEqual({
      name: "campaign",
      label: "Campaign",
      kind: "hidden",
      provider: {
        "forms-prefill": "query",
        "forms-prefill-param": "utm_campaign",
      },
    });
    expect(described.fields.find(f => f.name === "page")?.provider).toEqual({
      "forms-prefill": "path",
    });
  });

  it("passes the browser's token on for one response per browser", async () => {
    submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
    const { forms } = provider([
      { ...CONTACT, settings: { oneResponse: "browser" } },
    ]);
    // A browser token as the page script makes one (not a secret).
    const browser = "browser-made-for-this-test";
    await forms.accept(
      "f1",
      post([
        ["email", ["a@b.co"]],
        ["nextly-browser-token", [browser]],
      ])
    );
    expect(submitForm.mock.calls[0]?.[0].data).toMatchObject({
      "nextly-browser-token": browser,
    });
  });

  it("answers each of submitForm's outcomes as the receiver shows it", async () => {
    const { forms } = provider([CONTACT]);
    const cases: [Record<string, unknown>, unknown][] = [
      [
        { outcome: "accepted", redirect: "/thanks" },
        {
          kind: "sent",
          afterSending: { kind: "page", href: "/thanks" },
        },
      ],
      [
        { outcome: "invalid", validationErrors: { email: "Enter an email." } },
        {
          kind: "invalid",
          issues: [{ field: "email", message: "Enter an email." }],
        },
      ],
      [{ outcome: "closed" }, { kind: "closed" }],
      [{ outcome: "duplicate" }, { kind: "closed" }],
      [{ outcome: "no-such-form" }, { kind: "failed" }],
      [{ outcome: "failed" }, { kind: "failed" }],
    ];
    for (const [result, expected] of cases) {
      submitForm.mockResolvedValueOnce(result);
      expect(
        await forms.accept("f1", post([["email", ["a@b.co"]]])),
        JSON.stringify(result)
      ).toEqual(expected);
    }
  });

  it("asks nothing of submitForm for a closed or gone form", async () => {
    const { forms } = provider([
      { ...CONTACT, status: "closed", wentLiveAt: "2026-11-01T00:00:00.000Z" },
    ]);
    expect(await forms.accept("f1", post([]))).toEqual({ kind: "closed" });
    expect(await forms.accept("gone", post([]))).toEqual({ kind: "failed" });
    expect(submitForm).not.toHaveBeenCalled();
  });
});
