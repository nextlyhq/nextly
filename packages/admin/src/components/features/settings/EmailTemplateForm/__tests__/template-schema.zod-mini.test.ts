import { describe, it } from "vitest";

import { chainedTemplateSchemaFor } from "@admin/test-utils/classic-zod/email-template-schema";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import { DEFAULT_VALUES, templateSchemaFor } from "../schema";

/**
 * The template form judges as the chained-API schema it replaced did: each
 * bound that states no message of its own (read from zod's English locale),
 * the slug and variable-name patterns, optional texts held as "", the copied
 * addresses, the subject a layout may leave empty, and the refinement that
 * asks a coded email for its HTML.
 */
const template = {
  ...DEFAULT_VALUES,
  name: "Welcome",
  slug: "welcome",
  subject: "Welcome aboard",
  htmlContent: "<p>Hi</p>",
};

const shared = [
  template,
  { ...template, subject: "" },
  { ...template, subject: "s".repeat(501) },
  { ...template, htmlContent: "" },
  { ...template, format: "written", htmlContent: "", blocks: { blocks: [] } },
  { ...template, format: "mjml" },
  { ...template, name: "" },
  { ...template, name: "n".repeat(256) },
  { ...template, slug: "Welcome Email" },
  { ...template, slug: "" },
  { ...template, slug: "s".repeat(256) },
  { ...template, preheader: "p".repeat(256), fromOverride: "f".repeat(321) },
  { ...template, preheader: undefined, replyTo: "" },
  { ...template, providerId: 5 },
  {
    ...template,
    variables: [
      { name: "user.name", description: "", required: true },
      { name: "plan", required: false, presentation: { kind: "text" } },
    ],
  },
  {
    ...template,
    variables: [
      { name: "1st", description: "d".repeat(256), required: "yes" },
      { name: "", required: true },
      { name: "v".repeat(101), required: true },
    ],
  },
  {
    ...template,
    attachments: [
      { mediaId: "m1", displayName: "Terms.pdf", mimeType: "application/pdf" },
    ],
  },
  { ...template, attachments: [{ mediaId: "", displayName: 1 }] },
  {
    ...template,
    cc: ["ops@example.com", "Ops <ops@example.com>"],
    bcc: ["  audit@example.com  "],
  },
  {
    ...template,
    cc: ["ops", "a@b.com, c@d.com"],
    bcc: ["Ops <ops@example.com>\nBcc: x@y.com"],
  },
  { ...template, extra: "dropped" },
  {},
];

describe("email template schema on zod/mini", () => {
  it("judges a template as the chained schema did", () => {
    expectSameOutcomes(
      chainedTemplateSchemaFor(false),
      templateSchemaFor(false),
      shared
    );
  });

  it("judges a layout as the chained schema did", () => {
    expectSameOutcomes(
      chainedTemplateSchemaFor(true),
      templateSchemaFor(true),
      shared
    );
  });
});
