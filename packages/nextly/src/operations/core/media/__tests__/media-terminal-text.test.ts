/**
 * What `nextly media` prints holds no control character from a stored value. A caption, a tag or a
 * file name is anyone's text, kept as given, and an escape sequence printed as it is acts on the
 * operator's terminal (it can retitle the window, hide text or move the cursor) instead of reading
 * as text. Each view is checked: the list's table, `get`'s lines, and a delete's plan and answer.
 * A local file's name is printed the same way: an upload's plan, and its refusals, name it as
 * text, while the file itself is still read by its real name. The name holds the controls this
 * platform allows in one, so these cases run on Windows too.
 *
 * What separates these from plausible broken ones: escaping `get`'s lines alone leaves the list's
 * cells raw, and escaping the text views alone leaves the delete's plan raw; each case reaches one.
 * A list cell holding a list prints as JSON, which escapes the C0 controls and leaves DEL and the C1
 * ones as they are, so the tags have a case of their own.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Nextly } from "../../../../direct-api/nextly";
import type { OperationPlan, OperationRunContext } from "../../../definition";
import { MEDIA_READ_OPERATIONS } from "../read";
import { MEDIA_WRITE_OPERATIONS } from "../write";

/** An escape that sets the terminal window's title, then a newline, a DEL and a C1 control. */
const HOSTILE = "\u001b]0;owned\u0007line\nbreak\u007f\u009b";

/** An item whose caption, tags and file name are all hostile. */
const ITEM = {
  id: "item-1",
  filename: "uploads/item-1.pdf",
  originalFilename: `report${HOSTILE}.pdf`,
  mimeType: "application/pdf",
  size: 100,
  url: "/uploads/item-1.pdf",
  altText: null,
  caption: `caption${HOSTILE}`,
  tags: [`menu${HOSTILE}`, "spring"],
  folderId: null,
  uploadedBy: "ed",
  uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

/** A library holding that one item. */
const media = {
  find: () =>
    Promise.resolve({
      items: [ITEM],
      meta: {
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    }),
  findByID: () => Promise.resolve(ITEM),
  delete: () => Promise.resolve({ deleted: true }),
};

const CONTEXT: OperationRunContext = {
  door: "local",
  access: { kind: "person", person: { id: "ed", name: "Ed" } },
  site: { nextly: { media } as unknown as Nextly },
  plan: null,
};

const STYLE = { color: false, again: [] };

/** Any C0 control, DEL or C1 control. */
const CONTROL = /\p{Cc}/u;

function operation(id: string) {
  const found = [...MEDIA_READ_OPERATIONS, ...MEDIA_WRITE_OPERATIONS].find(
    op => op.id === id
  );
  if (found === undefined) throw new Error(`${id} is not declared`);
  return found;
}

function printed(lines: readonly string[]): string {
  // Joined with spaces, so a newline found is one a line itself held.
  return lines.join(" ");
}

describe("media's terminal text", () => {
  it("prints the list's cells with no control character, the text still shown", async () => {
    const list = operation("media.list");
    const result = await list.run(CONTEXT, {
      fields: ["id", "caption", "originalFilename"],
    } as never);
    const text = printed(list.text?.(result as never, STYLE) ?? []);
    expect(text).toContain("caption");
    expect(text).toContain("owned");
    expect(text).not.toMatch(CONTROL);
  });

  it("prints a list cell's tags with no control character, each tag still shown", async () => {
    const list = operation("media.list");
    const result = await list.run(CONTEXT, { fields: ["tags"] } as never);
    const text = printed(list.text?.(result as never, STYLE) ?? []);
    expect(text).toContain("menu");
    expect(text).toContain("spring");
    expect(text).not.toMatch(CONTROL);
  });

  it("prints get's lines with no control character", async () => {
    const get = operation("media.get");
    const result = await get.run(CONTEXT, { id: "item-1" } as never);
    const text = printed(get.text?.(result as never, STYLE) ?? []);
    expect(text).toContain("owned");
    expect(text).not.toMatch(CONTROL);
  });

  it("names the item in a delete's plan and answer with no control character", async () => {
    const remove = operation("media.delete");
    const plan = await remove.plan?.(CONTEXT, { id: "item-1" } as never);
    const planText = printed([
      ...(plan?.steps ?? []),
      String(plan?.summary?.detail ?? ""),
    ]);
    expect(planText).toContain("owned");
    expect(planText).not.toMatch(CONTROL);

    const result = await remove.run(CONTEXT, { id: "item-1" } as never);
    const text = printed(remove.text?.(result as never, STYLE) ?? []);
    expect(text).toContain("owned");
    expect(text).not.toMatch(CONTROL);
  });
});

/**
 * Control characters a file's name can hold on this platform. Windows refuses C0 controls (an
 * escape, a bell, a newline) in a name but allows DEL and the C1 controls, among them U+009B,
 * which a terminal reads as the start of an escape sequence; elsewhere a name holds all of them.
 * Either way the name on disk holds real control characters, so each case runs on every platform.
 */
const CONTROLS_IN_A_NAME =
  process.platform === "win32"
    ? "\u007f\u009b"
    : "\u001b]0;\u0007\nline\u007f\u009b";

describe("media upload's terminal text", () => {
  let folder = "";
  let hostileFile = "";

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "media-terminal-text-"));
    hostileFile = join(folder, `menu${CONTROLS_IN_A_NAME}owned.pdf`);
    await writeFile(hostileFile, "%PDF-1.4\n");
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("names the local file in an upload's plan with no control character, and still reads it", async () => {
    const upload = operation("media.upload");
    const plan = await upload.plan?.(CONTEXT, { file: hostileFile } as never);
    const planText = printed([
      ...(plan?.steps ?? []),
      String(plan?.summary?.detail ?? ""),
    ]);
    expect(planText).toContain("owned");
    expect(planText).not.toMatch(CONTROL);
    // The file was found and read by its real name: the plan holds its content's hash.
    expect(plan?.target.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("names the local file in an upload's refusals with no control character", async () => {
    const upload = operation("media.upload");
    const missing = await upload
      .plan?.(CONTEXT, { file: `${hostileFile}.gone` } as never)
      .catch((error: unknown) => error);
    expect(String((missing as Error).message)).toContain("owned");
    expect(String((missing as Error).message)).not.toMatch(CONTROL);

    // A run bound to a plan of other bytes is refused as changed, naming the file.
    const otherPlan = {
      target: { sha256: "0".repeat(64) },
    } as unknown as OperationPlan;
    const changed = await upload
      .run({ ...CONTEXT, plan: otherPlan }, { file: hostileFile } as never)
      .catch((error: unknown) => error);
    expect(String((changed as Error).message)).toContain("owned");
    expect(String((changed as Error).message)).not.toMatch(CONTROL);
  });
});
