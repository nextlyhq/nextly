/**
 * What an upload's plan says of its file is read from the file's bytes, in one read, whatever the
 * file system says of its size; and the size the file system gives still refuses a file too large
 * before any of it is read.
 *
 * What separates these from plausible broken ones: a plan that shows the size the file system
 * gives beside a hash of the bytes (a virtual file says 0 and holds more), or that names its type
 * from none of them; and a limit asked only while reading, which reads a file before refusing it.
 */
import { createHash } from "node:crypto";
import {
  mkdtemp,
  open,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { resolveUploadPolicy } from "../../../../services/upload-validation/upload-policy";
import type { OperationRunContext } from "../../../definition";
import { MEDIA_WRITE_OPERATIONS } from "../write";

const CONTEXT: OperationRunContext = {
  door: "local",
  access: { kind: "person", person: { id: "ed", name: "Ed" } },
  site: null,
  plan: null,
};

/** A web font: the one kind of file whose type is claimed only where its first bytes agree. */
const DATA = Buffer.from("wOF2 and the rest of the font");

let folder = "";
let file = "";
/** What every open file answers from, so a test can say what its size is. */
let handles: FileHandle;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "media-upload-plan-"));
  file = join(folder, "menu.woff2");
  await writeFile(file, DATA);
  const opened = await open(file);
  handles = Object.getPrototypeOf(opened) as FileHandle;
  await opened.close();
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => rm(folder, { recursive: true, force: true }));

/** Has the file system give `size` as every file's size, as a virtual file's may be wrong. */
function sizeSaid(size: number): void {
  const stat = handles.stat;
  vi.spyOn(handles, "stat").mockImplementation(async function (
    this: FileHandle
  ) {
    return Object.assign(await stat.call(this), { size });
  } as never);
}

function planned(path: string) {
  const upload = MEDIA_WRITE_OPERATIONS.find(op => op.id === "media.upload");
  if (upload?.plan === undefined) throw new Error("media.upload has no plan");
  return upload.plan(CONTEXT, { file: path } as never);
}

it("states the size, type and hash of the bytes read, where the file system gives no size", async () => {
  sizeSaid(0);
  const plan = await planned(file);

  expect(plan.target).toEqual({
    file: "menu.woff2",
    sha256: createHash("sha256").update(DATA).digest("hex"),
    size: DATA.length,
    mimeType: "font/woff2",
    folder: null,
  });
  expect(plan.steps.join(" ")).toContain(`(${String(DATA.length)} bytes, `);
});

it("refuses a file the file system says is too large before reading any of it", async () => {
  const most = resolveUploadPolicy().maxSize;
  sizeSaid(most + 1);
  const reads = [
    vi.spyOn(handles, "createReadStream"),
    vi.spyOn(handles, "read"),
  ];
  await expect(planned(file)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

it("refuses a file that turns out larger than it said, while reading it", async () => {
  const large = join(folder, "large");
  const opened = await open(large, "w");
  await opened.truncate(resolveUploadPolicy().maxSize + 1);
  await opened.close();
  sizeSaid(0);
  await expect(planned(large)).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
