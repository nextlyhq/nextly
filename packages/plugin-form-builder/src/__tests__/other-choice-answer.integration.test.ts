/**
 * An "Other" answer sent from a page with no script: the Form block draws the
 * Other choice and its box, the visitor ticks it and types, and the plain
 * form post sends the tick and the box apart. The submission keeps what was
 * typed as the field's answer; Other ticked with nothing typed is refused
 * beside its field, in plain words, and nothing is kept.
 *
 * Through the plugin's own form provider, as the page builder's receiver
 * hands it a post, on every configured dialect.
 *
 * @module __tests__/other-choice-answer.integration.test
 */
import { definePlugin } from "@nextlyhq/plugin-sdk";
import type { FormProvider } from "@nextlyhq/plugin-sdk/blocks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { FORMS_PROVIDER_ID } from "../form-provider/provider";
import { formBuilder } from "../plugin";
import { OTHER_ANSWER_LIMIT } from "../utils/other-choice";

/** The providers registered with the stand-in page builder, this boot. */
const registered: FormProvider[] = [];

/** A page builder offering only its `forms` service, as the real one does. */
const pageBuilderStandIn = definePlugin({
  name: "@nextlyhq/plugin-page-builder",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    services: {
      forms: () => ({
        register: (provider: FormProvider) => {
          registered.push(provider);
        },
      }),
    },
  },
} as never);

const FIELDS = [
  {
    type: "radio",
    name: "colour",
    label: "Colour",
    required: true,
    choicePictures: "images",
    choiceLayout: "2-columns",
    otherChoice: { label: "Something else" },
    options: [
      { label: "Red", value: "red", image: "media-red" },
      { label: "Blue", value: "blue" },
    ],
  },
  {
    type: "select",
    name: "extras",
    label: "Extras",
    allowMultiple: true,
    otherChoice: {},
    options: [
      { label: "Milk", value: "milk" },
      { label: "Sugar", value: "sugar" },
    ],
  },
];

describe.each(getConfiguredTestDialects())(
  "an Other answer sent from a page (%s)",
  dialect => {
    let current: TestNextly | undefined;
    afterEach(async () => {
      registered.length = 0;
      await current?.destroy();
      current = undefined;
    });

    async function boot() {
      const fb = formBuilder({
        spamProtection: { honeypot: true, recaptcha: { enabled: false } },
      });
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilderStandIn, fb.plugin],
        seedPublic: true,
      });
      const form = await current.nextly.create({
        collection: "forms",
        data: {
          name: "Survey",
          slug: "survey",
          status: "published",
          fields: FIELDS,
          settings: { honeypotEnabled: true },
        },
      });
      const provider = registered.find(each => each.id === FORMS_PROVIDER_ID);
      if (provider === undefined) throw new Error("no provider registered");
      return { nextly: current.nextly, provider, formId: String(form.item.id) };
    }

    /** A plain form post: each name with every value sent under it. */
    const native = (answers: Record<string, string[]>) => ({
      answers: new Map(Object.entries(answers)),
      request: new Request("http://localhost/forms/send", {
        method: "POST",
        headers: { "user-agent": "Browser/1" },
      }),
    });

    async function stored(nextly: TestNextly["nextly"]) {
      const { items } = await nextly.find({
        collection: "form-submissions",
        limit: 100,
        sort: "createdAt",
      });
      return items as { data: Record<string, unknown> }[];
    }

    it("describes the Other choice, the pictures and the layout for the page", async () => {
      const { provider, formId } = await boot();
      const described = await provider.describe(formId, {
        access: { as: "public" },
      });
      const fields = "fields" in described ? described.fields : [];
      const colour = fields.find(field => field.name === "colour");
      expect(colour).toMatchObject({
        layout: "2-columns",
        other: {
          label: "Something else",
          placeholder: "Please say",
          value: "__other",
          textName: "colour:other",
        },
      });
      expect(colour?.options?.[0]).toEqual({
        value: "red",
        label: "Red",
        image: "media-red",
      });
      expect(fields.find(field => field.name === "extras")?.other).toEqual({
        label: "Other",
        placeholder: "Please say",
        value: "__other",
        textName: "extras:other",
        // The page's box stops an answer longer than the one it is kept with.
        maxLength: OTHER_ANSWER_LIMIT,
      });
    });

    it("keeps what was typed as the answer, beside a set's picks", async () => {
      const { nextly, provider, formId } = await boot();
      expect(
        await provider.accept(
          formId,
          native({
            colour: ["__other"],
            "colour:other": ["  Green  "],
            extras: ["milk", "__other"],
            "extras:other": ["Honey"],
          })
        )
      ).toEqual({ kind: "sent" });
      const [kept] = await stored(nextly);
      expect(kept?.data).toMatchObject({
        colour: "Green",
        extras: ["milk", "Honey"],
      });
      // The box is folded into its field's answer, never kept on its own.
      expect(kept?.data).not.toHaveProperty("colour:other");
    });

    it("counts words typed with nothing picked as Other", async () => {
      const { nextly, provider, formId } = await boot();
      expect(
        await provider.accept(formId, native({ "colour:other": ["Green"] }))
      ).toEqual({ kind: "sent" });
      expect((await stored(nextly))[0]?.data).toMatchObject({
        colour: "Green",
      });
    });

    it("records a choice's image as used by its form, as the media library reads it", async () => {
      const { formId, nextly } = await boot();
      // The picture's item, then a save of the form, which records its uses.
      await current!.adapter.insert("media", {
        id: "media-red",
        filename: "2026/12/red.png",
        originalFilename: "red.png",
        mimeType: "image/png",
        size: 1,
        url: "/uploads/2026/12/red.png",
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });
      await nextly.update({
        collection: "forms",
        id: formId,
        data: { name: "Survey", _overwrite: true },
      });
      // The form's own row, as the record lists the documents using an item.
      const rows = await current!.adapter.select<Record<string, unknown>>(
        "nextly_media_usage",
        { where: { and: [{ column: "mediaId", op: "=", value: "media-red" }] } }
      );
      expect(
        rows.map(row => [
          row.subjectSlug ?? row.subject_slug,
          row.documentId ?? row.document_id,
        ])
      ).toEqual([["forms", formId]]);
    });

    it("refuses saving a form whose choice sends what the Other tick sends, on create and update", async () => {
      const { nextly, formId } = await boot();
      const colliding = [
        {
          type: "radio",
          name: "colour",
          label: "Colour",
          otherChoice: {},
          options: [{ label: "Odd", value: "__other" }],
        },
      ];
      /** Why a write was refused, as its validation error names it. */
      const refusal = async (write: Promise<unknown>) => {
        const error = await write.then(
          () => undefined,
          (thrown: unknown) => thrown
        );
        expect(error, "the write was refused").toBeDefined();
        return JSON.stringify(error, Object.getOwnPropertyNames(error));
      };
      expect(
        await refusal(
          nextly.create({
            collection: "forms",
            data: {
              name: "Clash",
              slug: "clash",
              status: "published",
              fields: colliding,
            },
          })
        )
      ).toContain('"code":"VALIDATION_ERROR"');
      expect(
        await refusal(
          nextly.update({
            collection: "forms",
            id: formId,
            data: { fields: colliding, _overwrite: true },
          })
        )
      ).toContain('"code":"VALIDATION_ERROR"');
      // Nothing was kept: no form under the refused create's slug.
      const { items } = await nextly.find({
        collection: "forms",
        where: { slug: { equals: "clash" } },
      });
      expect(items).toEqual([]);
      // The control: the same choice, with no Other to collide with, saves.
      const saved = await nextly.update({
        collection: "forms",
        id: formId,
        data: {
          fields: [{ ...colliding[0], otherChoice: undefined }],
          _overwrite: true,
        },
      });
      expect(saved.item).toBeDefined();
    });

    it("refuses Other ticked with nothing typed, beside its field, keeping nothing", async () => {
      const { nextly, provider, formId } = await boot();
      const refused = await provider.accept(
        formId,
        native({ colour: ["__other"], "colour:other": [""] })
      );
      expect(refused).toEqual({
        kind: "invalid",
        issues: [
          {
            field: "colour",
            message: "Please say what your other answer is.",
          },
        ],
      });
      expect(await stored(nextly)).toEqual([]);
    });
  }
);
