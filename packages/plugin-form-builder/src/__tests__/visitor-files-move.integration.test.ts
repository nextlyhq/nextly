/**
 * Visitors' files sent before they were private, moved on upgrade: out of the
 * media library into the plugin's private `form-files`, on a seeded site.
 *
 * What separates a correct move from the plausible broken ones:
 * - the dry run reports what will move and what stays, and writes nothing;
 * - each submission's answer names its private copy afterwards, and the copy's
 *   bytes hash the same as the original's (a move that rewrote the answer and
 *   lost or truncated the bytes fails here);
 * - an original nothing else uses is gone from the library, unreachable signed
 *   out at `/api/media`, while one also placed on a page stays there (a move
 *   that deletes every original, or keeps every one, fails);
 * - a file shared by two submissions is copied once, and both answers name it;
 * - a file `form-files` cannot take (SVG, over the size limit) stays where it
 *   is, its answer untouched;
 * - a move stopped partway carries on from where it stopped on its next run,
 *   with no second copy, and a second run moves nothing.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { definePlugin, type PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { NextlyError, runJobsPass, ServiceContainer } from "nextly";
import { createMediaHandlers } from "nextly/api/media-handlers";
import { buildClaims, signAccessToken } from "nextly/auth";
import { defineCollection, text, upload } from "nextly/config";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FORM_FILES_SLUG } from "../collections/files";
import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import {
  MOVE_VISITOR_FILES_JOB,
  moveDepsOf,
  moveMediaItem,
  type MoveDeps,
} from "../handlers/visitor-file-move";
import { RETENTION_JOB } from "../handlers/retention";
import { formBuilder } from "../plugin";

const ORIGIN = "http://localhost";
const PLUGIN = "@nextlyhq/plugin-form-builder";

/**
 * The key core records a built media usage record under. Until it is set,
 * every media item reads as in use, so nothing would be deleted.
 */
const USAGE_RECORDED = "media.usage.recorded:3";

/** The largest visitor's file the site takes, so one sent earlier is over it. */
const MAX_FILE = 2048;

/** A page that places a media item, as a site's own content does. */
const PAGES = defineCollection({
  slug: "fm_pages",
  fields: [
    text({ name: "title" }),
    upload({ name: "image", relationTo: "media" }),
  ],
});

const FIELDS = [
  { type: "text", name: "name", label: "Name" },
  { type: "file", name: "cv", label: "CV", accept: "application/pdf" },
  { type: "file", name: "photo", label: "Photo", accept: "image/*" },
];

function pdf(marker: string, padding = 0): Buffer {
  return Buffer.from(
    `%PDF-1.4\n%${marker}\n%${"x".repeat(padding)}\n%%EOF\n`,
    "ascii"
  );
}

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>',
  "utf8"
);

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

let current: TestNextly | undefined;
let probe: PluginContext | undefined;
let forms: PluginContext | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  const instance = current;
  current = undefined;
  probe = undefined;
  forms = undefined;
  await instance?.destroy();
});

/** A file as an earlier release kept a visitor's, in the media library. */
interface Legacy {
  mediaId: string;
  bytes: Buffer;
  submissionId: string;
}

/**
 * A site as an earlier release left it, each visitor's file a media item
 * an upload record names:
 * - Ada's CV, used nowhere else;
 * - Ben's CV, also placed on a page;
 * - Cy's photo, an SVG, a type private files never take;
 * - Dee's CV, larger than the site now takes;
 * - one CV Eve and Fay both name.
 */
async function seededSite(dialect: TestDialect) {
  const fb = formBuilder({
    spamProtection: { honeypot: false, recaptcha: { enabled: false } },
    uploads: { maxFileSize: MAX_FILE },
  });
  current = await createTestNextly({
    dialect,
    plugins: [
      {
        ...fb.plugin,
        init: async (ctx: PluginContext) => {
          forms = ctx;
          await fb.plugin.init?.(ctx);
        },
      },
      definePlugin({
        name: "@test/fm-probe",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init: ctx => {
          probe = ctx;
        },
      }),
    ],
    collections: [PAGES],
    seedPublic: true,
  });
  const t = current;
  const meta = t.getService("metaService" as never) as unknown as {
    set(key: string, value: unknown): Promise<void>;
  };
  await meta.set(USAGE_RECORDED, { rebuiltAt: new Date().toISOString() });
  const formId = String(
    (
      await t.nextly.create({
        collection: "forms",
        data: {
          name: "Apply",
          slug: "apply",
          status: "published",
          fields: FIELDS,
        },
      })
    ).item.id
  );

  /** A file in the media library, as the upload route kept it then. */
  const libraryFile = async (filename: string, bytes: Buffer, type: string) =>
    (
      await probe!.services.media.upload(
        {
          buffer: bytes,
          filename,
          mimeType: type,
          size: bytes.length,
        },
        { as: "system" }
      )
    ).id;

  /** A submission naming `mediaId` for `field`, its upload recorded. */
  const submitted = async (
    name: string,
    field: string,
    mediaId: string,
    recorded = true
  ) => {
    if (recorded) {
      await t.nextly.create({
        collection: FORM_UPLOADS_SLUG,
        data: { media: mediaId, form: formId, field, submission: null },
      });
    }
    // A trusted write claims the upload, as it did then.
    const submission = await t.nextly.create({
      collection: "form-submissions",
      data: { form: formId, data: { name, [field]: mediaId } },
    });
    return String(submission.item.id);
  };

  const legacy = async (
    name: string,
    field: string,
    file: { filename: string; bytes: Buffer; type: string }
  ): Promise<Legacy> => {
    const mediaId = await libraryFile(file.filename, file.bytes, file.type);
    const submissionId = await submitted(name, field, mediaId);
    return { mediaId, bytes: file.bytes, submissionId };
  };

  const pdfFile = (name: string, padding = 0) => ({
    filename: `${name}-cv.pdf`,
    bytes: pdf(name, padding),
    type: "application/pdf",
  });

  const ada = await legacy("ada", "cv", pdfFile("ada"));
  const ben = await legacy("ben", "cv", pdfFile("ben"));
  const cy = await legacy("cy", "photo", {
    filename: "cy.svg",
    bytes: SVG,
    type: "image/svg+xml",
  });
  const dee = await legacy("dee", "cv", pdfFile("dee", MAX_FILE));
  const eve = await legacy("eve", "cv", pdfFile("eve"));
  // Fay's answer names Eve's file: a trusted write records it as hers too.
  const faySubmission = await submitted("fay", "cv", eve.mediaId, false);
  const fay: Legacy = { ...eve, submissionId: faySubmission };
  // Staff placed Ben's file on a page from the media library.
  await t.nextly.create({
    collection: PAGES.slug,
    data: { title: "Our team", image: ben.mediaId },
  });

  /** A person signed in, holding the preset role `preset`. */
  const services = new ServiceContainer(t.adapter);
  const person = async (name: string, preset?: string) => {
    const created = await t.nextly.users.create({
      email: `${name}@example.com`,
      password: "Password123!",
      data: { name, isActive: true },
    });
    const userId = created.item.id;
    if (preset) {
      const role = await services.roles.findRoleIdBySlug(preset);
      if (!role) throw new Error(`the ${preset} preset was not seeded`);
      await services.userRoles.assignRoleToUser(userId, String(role.id));
    }
    const token = await signAccessToken(
      buildClaims({
        userId,
        email: `${name}@example.com`,
        name,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET ?? ""
    );
    return `nextly_session=${token}`;
  };
  // The instance's first user is its super-admin.
  const owner = await person("owner");

  return {
    t,
    fb,
    formId,
    owner,
    person,
    submitted,
    ada,
    ben,
    cy,
    dee,
    eve,
    fay,
  };
}

/** The move, queued as its sweep is kept queued, and one run of the jobs. */
async function runMove(t: TestNextly) {
  await t.nextly.jobs.queue({
    task: MOVE_VISITOR_FILES_JOB,
    input: null,
  } as never);
  await runJobsPass(t.adapter as never, t.getService("jobRegistry" as never));
}

/**
 * `deps`, its `skip + 1`th write of `slug` failing the way a process
 * stopping there would: nothing after it happens.
 */
function stoppingAt(deps: MoveDeps, slug: string, skip = 0): MoveDeps {
  let writes = 0;
  const write = deps.collections.updateEntry as (
    ...a: unknown[]
  ) => Promise<unknown>;
  return {
    ...deps,
    collections: {
      updateEntry: (async (...args: unknown[]) => {
        if (args[0] === slug && writes++ === skip) {
          throw new Error("the process stopped here");
        }
        return write(...args);
      }) as MoveDeps["collections"]["updateEntry"],
    },
  };
}

/** The nightly retention pass, queued as its schedule queues it, and run. */
async function runNightly(t: TestNextly) {
  await t.nextly.jobs.queue({ task: RETENTION_JOB, input: null } as never);
  await runJobsPass(t.adapter as never, t.getService("jobRegistry" as never));
}

/** A request at `/admin/api/plugins/<plugin>/visitor-files-move`. */
async function moveRoute(cookie: string, method: "GET" | "POST" = "GET") {
  const path = ["plugins", PLUGIN, "visitor-files-move"];
  const request = new Request(`${ORIGIN}/admin/api/${path.join("/")}`, {
    method,
    headers: { origin: ORIGIN, cookie },
  });
  const context = { params: Promise.resolve({ params: path }) };
  const handlers = createDynamicHandlers();
  const res =
    method === "POST"
      ? await handlers.POST(request, context)
      : await handlers.GET(request, context);
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

/** `GET /api/media/...` on the public mount, signed out. */
async function publicMedia(...path: string[]) {
  const res = await createMediaHandlers({ requireAuth: false }).GET(
    new Request(`${ORIGIN}/api/media/${path.join("/")}`),
    { params: Promise.resolve({ path }) }
  );
  return { status: res.status, text: await res.text() };
}

async function mediaExists(id: string): Promise<boolean> {
  try {
    await probe!.services.media.findById(id, {});
    return true;
  } catch (error) {
    if (NextlyError.isNotFound(error)) return false;
    throw error;
  }
}

/** The answer `field` of the submission `id`. */
async function answer(t: TestNextly, id: string, field: string) {
  const submission = (await t.nextly.findByID({
    collection: "form-submissions",
    id,
  } as never)) as { data: Record<string, unknown> | string };
  const data =
    typeof submission.data === "string"
      ? (JSON.parse(submission.data) as Record<string, unknown>)
      : submission.data;
  return data[field];
}

/** The private file a submission's CV answer names now, with its bytes. */
async function privateCv(t: TestNextly, submissionId: string) {
  const entry = (await t.nextly.findByID({
    collection: FORM_FILES_SLUG,
    id: String(await answer(t, submissionId, "cv")),
  } as never)) as { id: string; storageKey: string; filename: string };
  const bytes = await readFile(
    join(t.basePath, ".nextly", "private", entry.storageKey)
  );
  return { id: String(entry.id), filename: entry.filename, bytes };
}

async function privateFileCount(t: TestNextly): Promise<number> {
  return (
    await t.nextly.find({ collection: FORM_FILES_SLUG, limit: 50 } as never)
  ).items.length;
}

describe.each(getConfiguredTestDialects())(
  "visitors' files moved on upgrade (%s)",
  dialect => {
    it("reports what will move and writes nothing, then moves each verified, keeping what it must", async () => {
      const site = await seededSite(dialect);
      const { t, owner, ada, ben, cy, dee, eve, fay } = site;
      // The form no longer asks the name: the answers given still keep it.
      await t.nextly.update({
        collection: "forms",
        id: site.formId,
        data: { fields: FIELDS.slice(1), _overwrite: true },
      } as never);

      const plan = await moveRoute(owner);
      expect(plan.status).toBe(200);
      expect(plan.body).toMatchObject({
        willMove: 2,
        willMoveKeepOriginal: 1,
        originalsInUse: 0,
        stay: { type: 1, size: 1, missing: 0 },
        complete: true,
        canMove: true,
        mayMove: true,
      });
      // The dry run wrote nothing.
      expect(await privateFileCount(t)).toBe(0);
      expect(await answer(t, ada.submissionId, "cv")).toBe(ada.mediaId);

      // A person who reads submissions but may not change forms cannot run it.
      const viewer = await site.person("viewer", "viewer");
      const seen = await moveRoute(viewer);
      expect(seen.status).toBe(200);
      expect(seen.body).toMatchObject({ willMove: 2, mayMove: false });
      expect((await moveRoute(viewer, "POST")).status).toBe(403);
      expect(await privateFileCount(t)).toBe(0);

      const after = await moveRoute(owner, "POST");
      expect(after.status).toBe(200);
      expect(after.body).toMatchObject({
        willMove: 0,
        willMoveKeepOriginal: 0,
        originalsInUse: 1,
        stay: { type: 1, size: 1, missing: 0 },
      });

      const adaCv = await privateCv(t, ada.submissionId);
      expect(sha256(adaCv.bytes)).toBe(sha256(ada.bytes));
      expect(adaCv.filename).toBe("ada-cv.pdf");
      expect(await answer(t, ada.submissionId, "name")).toBe("ada");
      // Not an edit of what Ada sent: nothing says it was edited.
      const adaRow = (await t.nextly.findByID({
        collection: "form-submissions",
        id: ada.submissionId,
      } as never)) as { editedAt?: unknown; editedBy?: unknown };
      expect(adaRow.editedAt ?? null).toBe(null);
      expect(adaRow.editedBy ?? null).toBe(null);
      expect(await mediaExists(ada.mediaId)).toBe(false);
      // Gone from the public media library, read or listed, signed out.
      expect((await publicMedia(ada.mediaId)).status).toBe(404);
      const listed = await publicMedia();
      expect(listed.status).toBe(200);
      expect(listed.text).not.toContain(ada.mediaId);
      expect(listed.text).not.toContain("ada-cv.pdf");

      // Placed on a page: moved, and the library keeps the original.
      const benCv = await privateCv(t, ben.submissionId);
      expect(sha256(benCv.bytes)).toBe(sha256(ben.bytes));
      expect(await mediaExists(ben.mediaId)).toBe(true);

      // Shared: one copy, named by both answers.
      const eveCv = await privateCv(t, eve.submissionId);
      expect(sha256(eveCv.bytes)).toBe(sha256(eve.bytes));
      expect(await answer(t, fay.submissionId, "cv")).toBe(eveCv.id);
      expect(await mediaExists(eve.mediaId)).toBe(false);

      // What private files never take stays, its answer untouched.
      expect(await answer(t, cy.submissionId, "photo")).toBe(cy.mediaId);
      expect(await mediaExists(cy.mediaId)).toBe(true);
      expect(await answer(t, dee.submissionId, "cv")).toBe(dee.mediaId);
      expect(await mediaExists(dee.mediaId)).toBe(true);

      expect(await privateFileCount(t)).toBe(3);

      // Run again: nothing left to move, nothing copied twice.
      await runMove(t);
      expect(await privateFileCount(t)).toBe(3);
      expect((await privateCv(t, ada.submissionId)).id).toBe(adaCv.id);
    });

    it("carries on from where a move stopped, with no second copy", async () => {
      const { t, fb, ada } = await seededSite(dialect);
      const deps = moveDepsOf(forms!, fb.config)!;

      // Stopped after copying, before its record or answer named the copy.
      await expect(
        moveMediaItem(stoppingAt(deps, deps.uploadsSlug), ada.mediaId)
      ).rejects.toThrow("the process stopped here");
      expect(await privateFileCount(t)).toBe(1);
      expect(await answer(t, ada.submissionId, "cv")).toBe(ada.mediaId);
      expect(await mediaExists(ada.mediaId)).toBe(true);

      // Stopped again, after its record named the copy, before its answer did.
      await expect(
        moveMediaItem(stoppingAt(deps, "form-submissions"), ada.mediaId)
      ).rejects.toThrow("the process stopped here");
      expect(await privateFileCount(t)).toBe(1);
      expect(await answer(t, ada.submissionId, "cv")).toBe(ada.mediaId);
      expect(await mediaExists(ada.mediaId)).toBe(true);

      // The move and the nightly pass finish it, with the first copy.
      await runMove(t);
      await runNightly(t);
      const adaCv = await privateCv(t, ada.submissionId);
      expect(sha256(adaCv.bytes)).toBe(sha256(ada.bytes));
      expect(await mediaExists(ada.mediaId)).toBe(false);
      expect(await privateFileCount(t)).toBe(3);
      const copies = (
        await t.nextly.find({ collection: FORM_FILES_SLUG, limit: 10 } as never)
      ).items as Array<{ id: string; movedFrom?: string }>;
      expect(copies.find(copy => copy.movedFrom === ada.mediaId)?.id).toBe(
        adaCv.id
      );
    });

    it("deletes an original the site used once nothing uses it, on the nightly pass", async () => {
      const { t, ben } = await seededSite(dialect);
      await runMove(t);
      expect(await mediaExists(ben.mediaId)).toBe(true);

      // Still on the page: the nightly pass keeps it.
      await runNightly(t);
      expect(await mediaExists(ben.mediaId)).toBe(true);

      const pages = await t.nextly.find({ collection: PAGES.slug, limit: 5 });
      const page = pages.items[0] as { id: string };
      await t.nextly.update({
        collection: PAGES.slug,
        id: page.id,
        data: { image: null, _overwrite: true },
      } as never);
      await runNightly(t);
      expect(await mediaExists(ben.mediaId)).toBe(false);
      const record = (
        await t.nextly.find({ collection: FORM_UPLOADS_SLUG, limit: 20 })
      ).items.find(
        row => (row as { submission?: string }).submission === ben.submissionId
      ) as { media?: string | null; file?: string | null };
      expect(record.media ?? null).toBe(null);
      expect(record.file).toBe(String(await answer(t, ben.submissionId, "cv")));
    });

    it("moves nothing where this site cannot keep files privately, and says so", async () => {
      vi.stubEnv("VERCEL", "1");
      const { t, owner, ada } = await seededSite(dialect);
      await runMove(t);
      expect(await privateFileCount(t)).toBe(0);
      expect(await answer(t, ada.submissionId, "cv")).toBe(ada.mediaId);
      expect(await mediaExists(ada.mediaId)).toBe(true);

      const report = await moveRoute(owner);
      expect(report.body).toMatchObject({ canMove: false, willMove: 2 });
    });

    it("finishes a switch the nightly pass finds stopped, before the original goes", async () => {
      const { t, fb, eve, fay } = await seededSite(dialect);
      const deps = moveDepsOf(forms!, fb.config)!;
      // Stopped after Eve's record and answer named the copy, before Fay's
      // record did.
      await expect(
        moveMediaItem(stoppingAt(deps, deps.uploadsSlug, 1), eve.mediaId)
      ).rejects.toThrow("the process stopped here");

      await runNightly(t);
      const copy = String(await answer(t, eve.submissionId, "cv"));
      expect(await answer(t, fay.submissionId, "cv")).toBe(copy);
      const records = (
        await t.nextly.find({ collection: FORM_UPLOADS_SLUG, limit: 50 })
      ).items as Array<{ submission?: string; file?: string | null }>;
      for (const id of [eve.submissionId, fay.submissionId]) {
        expect(records.find(row => row.submission === id)?.file).toBe(copy);
      }
      expect(await mediaExists(eve.mediaId)).toBe(false);
    });

    it("keeps track of a kept original when its submission is deleted", async () => {
      const { t, ben } = await seededSite(dialect);
      await runMove(t);
      expect(await mediaExists(ben.mediaId)).toBe(true);

      await t.nextly.delete({
        collection: "form-submissions",
        id: ben.submissionId,
      } as never);
      // The page still uses it: kept.
      await runNightly(t);
      expect(await mediaExists(ben.mediaId)).toBe(true);

      const page = (await t.nextly.find({ collection: PAGES.slug, limit: 5 }))
        .items[0] as { id: string };
      await t.nextly.update({
        collection: PAGES.slug,
        id: page.id,
        data: { image: null, _overwrite: true },
      } as never);
      await runNightly(t);
      expect(await mediaExists(ben.mediaId)).toBe(false);
    });

    it("keeps an original a notification still waits to send, until it is sent", async () => {
      const { t, ada } = await seededSite(dialect);
      const send = await t.nextly.create({
        collection: "form-submission-sends",
        data: {
          submission: ada.submissionId,
          queuedId: "queued-1",
          sendKey: "key-1",
          state: "retrying",
        },
      });
      await runMove(t);
      // Moved, and the original kept for the retry that will read it.
      expect(String(await answer(t, ada.submissionId, "cv"))).not.toBe(
        ada.mediaId
      );
      expect(await mediaExists(ada.mediaId)).toBe(true);

      await t.nextly.update({
        collection: "form-submission-sends",
        id: String(send.item.id),
        data: { state: "sent", _overwrite: true },
      } as never);
      await runNightly(t);
      expect(await mediaExists(ada.mediaId)).toBe(false);
    });

    it("moves a file every holder names, however many hold it", async () => {
      const { t, eve, submitted } = await seededSite(dialect);
      // More holders than one page of records reads.
      const more: string[] = [];
      for (let i = 0; i < 55; i++) {
        more.push(await submitted(`holder-${i}`, "cv", eve.mediaId, false));
      }
      await runMove(t);
      const copy = String(await answer(t, eve.submissionId, "cv"));
      expect(copy).not.toBe(eve.mediaId);
      for (const id of more) expect(await answer(t, id, "cv")).toBe(copy);
      expect(await mediaExists(eve.mediaId)).toBe(false);
    });

    it("claims a kept original for a later submission by the original, and moves it too", async () => {
      const { t, ben, submitted } = await seededSite(dialect);
      await runMove(t);
      const copy = String(await answer(t, ben.submissionId, "cv"));
      // A trusted write naming Ben's original, which the library still has.
      const later = await submitted("gil", "cv", ben.mediaId, false);
      const records = (
        await t.nextly.find({ collection: FORM_UPLOADS_SLUG, limit: 50 })
      ).items as Array<{
        submission?: string;
        file?: string | null;
        media?: string | null;
      }>;
      const gil = records.find(row => row.submission === later);
      expect(gil?.media).toBe(ben.mediaId);
      expect(gil?.file ?? null).toBe(null);

      const page = (await t.nextly.find({ collection: PAGES.slug, limit: 5 }))
        .items[0] as { id: string };
      await t.nextly.update({
        collection: PAGES.slug,
        id: page.id,
        data: { image: null, _overwrite: true },
      } as never);
      await runMove(t);
      await runNightly(t);
      expect(await answer(t, later, "cv")).toBe(copy);
      expect(await mediaExists(ben.mediaId)).toBe(false);
    });
  }
);
