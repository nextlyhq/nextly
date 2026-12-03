/**
 * Moving an existing site's local uploads out of `public/uploads` into
 * `.nextly/uploads`, and back, on a seeded site: the dry run changes nothing,
 * the move loses no file and changes no address or validator, a stopped move
 * resumes, a conflict keeps both files, and every stored address answers
 * before, during and after.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createUploadsHandlers } from "../../api/uploads";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { pdfDocument } from "../../services/upload-validation/__tests__/format-fixtures";
import { getMediaStorage } from "../storage";
import {
  planUploadsMove,
  runUploadsMove,
  type UploadsMoveDirection,
} from "../local-uploads-move";

const ORIGIN = "http://localhost";

/** Every stored file below `dir`, by its stored path; dot-names are the storage's own. */
async function storedBelow(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .filter(stored => !stored.split("/").some(part => part.startsWith(".")))
    .sort();
}

async function sha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

/** A signed-out GET of an `/uploads/...` address. */
function getUploads(url: string): Promise<Response> {
  return createUploadsHandlers().GET(new Request(`${ORIGIN}${url}`));
}

describe.each(getConfiguredTestDialects())(
  "moving a site's local uploads out of public/ (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let previous: string;
    let current: string;
    /** Every address the site handed out, with the bytes it names. */
    const addresses = new Map<string, Buffer>();

    function options(direction: UploadsMoveDirection) {
      return {
        currentFolder: current,
        previousFolder: previous,
        direction,
        appRoot: t.basePath,
        baseUrl: "/uploads",
      };
    }

    async function upload(name: string): Promise<string> {
      const data = pdfDocument(name);
      const item = await t.nextly.media.upload({
        file: {
          data,
          name: `${name}.pdf`,
          mimetype: "application/pdf",
          size: data.length,
        },
      });
      addresses.set(item.url, data);
      return item.url;
    }

    /** Every address answers with its own bytes; their validators, by address. */
    async function everyAddressAnswers(): Promise<Map<string, string>> {
      const tags = new Map<string, string>();
      for (const [url, bytes] of addresses) {
        const answer = await getUploads(url);
        expect(answer.status, url).toBe(200);
        expect(Buffer.from(await answer.arrayBuffer()).equals(bytes)).toBe(
          true
        );
        tags.set(url, answer.headers.get("etag") ?? "");
      }
      return tags;
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
      });
      previous = join(t.basePath, "public/uploads");
      current = join(t.basePath, ".nextly/uploads");
      // A site an earlier version made: a file already in public/uploads.
      const before = pdfDocument("before");
      await mkdir(join(previous, "2025/01"), { recursive: true });
      await writeFile(join(previous, "2025/01/from-before.pdf"), before);
      addresses.set("/uploads/2025/01/from-before.pdf", before);
    }, 60_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("keeps writing uploads to public/uploads until the site moves, so upgrading changes nothing on disk", async () => {
      const url = await upload("before-move");
      expect(await storedBelow(previous)).toContain(
        url.replace("/uploads/", "")
      );
      expect(await storedBelow(current)).toEqual([]);
      await everyAddressAnswers();
    });

    it("refuses to move without the route that serves files outside public/, and says which file to add", async () => {
      const plan = await planUploadsMove(options("forward"));
      expect(plan.refusals.join(" ")).toContain(
        "src/app/uploads/[...path]/route.ts"
      );
      await expect(runUploadsMove(options("forward"))).rejects.toThrow();
      expect(await storedBelow(current)).toEqual([]);
    });

    it("refuses to move files off a mounted disk of their own", async () => {
      const plan = await planUploadsMove({
        ...options("forward"),
        skipRouteCheck: true,
        deviceOf: async folder => (folder === previous ? 2 : 1),
      });
      expect(plan.refusals.join(" ")).toContain("mounted disk");
    });

    it("refuses to move between two names for one folder, and deletes nothing", async () => {
      const real = join(t.basePath, "alias/public/uploads");
      const alias = join(t.basePath, "alias/.nextly/uploads");
      await mkdir(join(real, "2025/03"), { recursive: true });
      await writeFile(join(real, "2025/03/only-copy.pdf"), pdfDocument("only"));
      await mkdir(join(t.basePath, "alias/.nextly"), { recursive: true });
      await symlink(real, alias);
      const aliased = {
        ...options("forward"),
        currentFolder: alias,
        previousFolder: real,
        skipRouteCheck: true,
      };

      const plan = await planUploadsMove(aliased);
      expect(plan.refusals.join(" ")).toContain("same folder");
      await expect(runUploadsMove(aliased)).rejects.toThrow();
      expect(existsSync(join(real, "2025/03/only-copy.pdf"))).toBe(true);
    });

    it("plans the move in a dry run and changes nothing", async () => {
      await mkdir(join(t.basePath, "src/app/uploads/[...path]"), {
        recursive: true,
      });
      await writeFile(
        join(t.basePath, "src/app/uploads/[...path]/route.ts"),
        "export {};\n"
      );
      const onDisk = await storedBelow(previous);

      const plan = await planUploadsMove(options("forward"));

      expect(plan.refusals).toEqual([]);
      expect(plan.files.map(file => file.path)).toEqual(onDisk);
      expect(plan.bytes).toBeGreaterThan(0);
      expect(await storedBelow(previous)).toEqual(onDisk);
      expect(await storedBelow(current)).toEqual([]);
      expect(existsSync(join(t.basePath, ".nextly/uploads-move.ndjson"))).toBe(
        false
      );
    });

    it("moves every file, checked by its checksum, keeping each address and its validator", async () => {
      const tagsBefore = await everyAddressAnswers();
      const onDisk = await storedBelow(previous);
      const sums = new Map<string, string>();
      const times = new Map<string, number>();
      for (const stored of onDisk) {
        sums.set(stored, await sha256(join(previous, stored)));
        // To the millisecond, the grain the validator is built from.
        times.set(
          stored,
          Math.floor((await stat(join(previous, stored))).mtimeMs)
        );
      }

      const result = await runUploadsMove(options("forward"));

      expect(result.moved.sort()).toEqual(onDisk);
      expect(result.conflicts).toEqual([]);
      expect(await storedBelow(previous)).toEqual([]);
      expect(await storedBelow(current)).toEqual(onDisk);
      for (const stored of onDisk) {
        expect(await sha256(join(current, stored))).toBe(sums.get(stored));
        expect(Math.floor((await stat(join(current, stored))).mtimeMs)).toBe(
          times.get(stored)
        );
      }
      // The same validators: no browser or CDN copy is made stale.
      expect(await everyAddressAnswers()).toEqual(tagsBefore);

      const journal = (
        await readFile(join(t.basePath, ".nextly/uploads-move.ndjson"), "utf8")
      )
        .trim()
        .split("\n")
        .map(line => JSON.parse(line) as { step: string; path?: string });
      expect(
        journal
          .filter(entry => entry.step === "moved")
          .map(entry => entry.path)
          .sort()
      ).toEqual(onDisk);
      expect(existsSync(join(t.basePath, ".nextly/uploads-move.lock"))).toBe(
        false
      );
    });

    it("writes new uploads outside public/ once moved", async () => {
      const url = await upload("after-move");
      expect(await storedBelow(current)).toContain(
        url.replace("/uploads/", "")
      );
      expect(await storedBelow(previous)).toEqual([]);
    });

    it("resumes a move that stopped part-way, and keeps both files of a conflict", async () => {
      // Stopped after copying, before deleting: the same bytes in both places.
      const resumed = "2025/02/copied-not-deleted.pdf";
      const same = pdfDocument("same");
      for (const folder of [previous, current]) {
        await mkdir(join(folder, "2025/02"), { recursive: true });
        await writeFile(join(folder, resumed), same);
      }
      // Two different files under one name: neither may be lost.
      const clash = "2025/02/two-versions.pdf";
      await writeFile(join(previous, clash), pdfDocument("old"));
      await writeFile(join(current, clash), pdfDocument("new"));

      // A link at the new place reads the original's bytes, but is no copy.
      const linked = "2025/02/linked-not-copied.pdf";
      await writeFile(join(previous, linked), pdfDocument("linked"));
      await symlink(join(previous, linked), join(current, linked));

      const result = await runUploadsMove(options("forward"));

      expect(result.identical).toEqual([resumed]);
      expect(result.conflicts.sort()).toEqual([linked, clash].sort());
      expect(await readFile(join(previous, linked))).toEqual(
        pdfDocument("linked")
      );
      expect(existsSync(join(previous, resumed))).toBe(false);
      expect(await readFile(join(current, resumed))).toEqual(same);
      expect(await readFile(join(previous, clash))).toEqual(pdfDocument("old"));
      expect(await readFile(join(current, clash))).toEqual(pdfDocument("new"));
    });

    it("moves everything back with --back, and the site writes to public/uploads again", async () => {
      // The conflicts are settled by hand first, as the command asks.
      await rm(join(previous, "2025/02/two-versions.pdf"));
      await rm(join(current, "2025/02/linked-not-copied.pdf"));
      await rename(
        join(previous, "2025/02/linked-not-copied.pdf"),
        join(current, "2025/02/linked-not-copied.pdf")
      );
      const tagsBefore = await everyAddressAnswers();
      const inCurrent = await storedBelow(current);

      const result = await runUploadsMove(options("back"));

      expect(result.moved.sort()).toEqual(inCurrent);
      expect(await storedBelow(current)).toEqual([]);
      expect(await storedBelow(previous)).toEqual(inCurrent);
      expect(await everyAddressAnswers()).toEqual(tagsBefore);

      const url = await upload("after-back");
      expect(await storedBelow(previous)).toContain(
        url.replace("/uploads/", "")
      );
    });

    it("never brings back a file the site deletes while it is being moved", async () => {
      const deleted = (await storedBelow(previous))[0];
      const adapter = getMediaStorage().getAdapterForCollection("media");
      let deletedOnce = false;

      const result = await runUploadsMove({
        ...options("forward"),
        // The site deletes the file once its copy is in place, as a delete
        // running beside the move can.
        onCopied: async stored => {
          if (stored !== deleted || deletedOnce) return;
          deletedOnce = true;
          await adapter.delete(stored);
        },
      });

      expect(deletedOnce).toBe(true);
      expect(result.gone).toContain(deleted);
      expect(existsSync(join(current, deleted))).toBe(false);
      expect(existsSync(join(previous, deleted))).toBe(false);
      expect((await getUploads(`/uploads/${deleted}`)).status).toBe(404);
    });

    it("moves an upload that lands in the old folder while the move runs", async () => {
      await mkdir(join(previous, "2025/04"), { recursive: true });
      await writeFile(join(previous, "2025/04/first.pdf"), pdfDocument("1st"));
      const late = "2025/04/late.pdf";
      let landed = false;

      const result = await runUploadsMove({
        ...options("forward"),
        // An upload that chose the old folder just before the switch,
        // finishing once the first listing was taken.
        onCopied: async () => {
          if (landed) return;
          landed = true;
          await writeFile(join(previous, late), pdfDocument("late"));
        },
      });

      expect(result.moved).toContain(late);
      expect(await storedBelow(previous)).toEqual([]);
      expect(await readFile(join(current, late))).toEqual(pdfDocument("late"));
    });

    it("never moves a file through a folder that links outside the destination", async () => {
      const outside = join(t.basePath, "outside-uploads");
      await mkdir(outside, { recursive: true });
      await symlink(outside, join(current, "2025-linked"));
      await mkdir(join(previous, "2025-linked"), { recursive: true });
      const stored = "2025-linked/away.pdf";
      await writeFile(join(previous, stored), pdfDocument("away"));

      const result = await runUploadsMove(options("forward"));

      expect(result.conflicts).toContain(stored);
      expect(await readFile(join(previous, stored))).toEqual(
        pdfDocument("away")
      );
      expect(existsSync(join(outside, "away.pdf"))).toBe(false);
    });
  }
);
