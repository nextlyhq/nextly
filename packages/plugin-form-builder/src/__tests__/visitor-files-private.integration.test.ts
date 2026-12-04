/**
 * A visitor's file is private: it never reaches the media library, so no
 * public list or read shows it and it has no public address.
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createMediaHandlers } from "nextly/api/media-handlers";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { formBuilder } from "../plugin";

const FIELDS = [
  { type: "text", name: "name", label: "Name" },
  { type: "file", name: "cv", label: "CV", accept: "application/pdf" },
];

/** A small PDF. */
const PDF = Buffer.from("%PDF-1.4\n%visitor-cv\n%%EOF\n", "ascii");

let current: TestNextly | undefined;

afterEach(async () => {
  const instance = current;
  current = undefined;
  await instance?.destroy();
});

async function boot(dialect: TestDialect) {
  const fb = formBuilder({
    spamProtection: { honeypot: false, recaptcha: { enabled: false } },
  });
  current = await createTestNextly({
    dialect,
    plugins: [fb.plugin],
    seedPublic: true,
  });
  const t = current;
  await t.nextly.create({
    collection: "forms",
    data: { name: "Apply", slug: "apply", status: "published", fields: FIELDS },
  });
  return t;
}

/** A visitor's upload of a PDF for the form's `cv` field: the id it answers. */
async function uploadCv(): Promise<string> {
  const body = new FormData();
  body.append("field", "cv");
  body.append(
    "file",
    new File([new Uint8Array(PDF)], "cv.pdf", { type: "application/pdf" })
  );
  const res = await createDynamicHandlers().POST(
    new Request("http://localhost/api/forms/apply/upload", {
      method: "POST",
      body,
    }),
    { params: Promise.resolve({ params: ["forms", "apply", "upload"] }) }
  );
  expect(res.status).toBe(201);
  const answer = (await res.json()) as {
    fileId?: unknown;
    mediaId?: unknown;
  };
  return String(answer.fileId ?? answer.mediaId);
}

/** `GET /api/media/...` on the public mount, signed out. */
async function publicMedia(...path: string[]) {
  const res = await createMediaHandlers({ requireAuth: false }).GET(
    new Request(`http://localhost/api/media/${path.join("/")}`),
    { params: Promise.resolve({ path }) }
  );
  return { status: res.status, text: await res.text() };
}

describe.each(getConfiguredTestDialects())(
  "a visitor's file is private (%s)",
  dialect => {
    it("is not in the media library's public list", async () => {
      await boot(dialect);
      const id = await uploadCv();

      const list = await publicMedia();
      expect(list.status).toBe(200);
      expect(list.text).not.toContain(id);
      expect(list.text).not.toContain("cv.pdf");
    });

    it("cannot be read from the media library, and has no /uploads address", async () => {
      await boot(dialect);
      const id = await uploadCv();

      const read = await publicMedia(id);
      expect(read.text).not.toContain("/uploads/");
      expect(read.status).toBe(404);
    });
  }
);
