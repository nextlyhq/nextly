/**
 * The local disk's private store: its signed links, its folder, and how it
 * writes.
 *
 * What separates a correct implementation from the plausible broken ones:
 * - a link is honoured only for the key, method, size and time it was signed
 *   for, by this install's secret: each refusal below changes ONE of those
 *   and keeps the rest, beside a control that the unchanged link passes;
 * - a key never reaches outside the private folder, which is never below
 *   `public/`;
 * - an upload of more bytes than signed stops and leaves nothing, and one of
 *   fewer is refused and leaves nothing;
 * - a file is replaced whole or not at all: a reader never meets part of one.
 */
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import {
  LocalPrivateStore,
  signLocalFileLink,
  verifyLocalFileLink,
  type LocalFileLinkClaims,
} from "../adapters/local-private-store";

const SECRET = "a-secret-of-at-least-thirty-two-characters!!";
const KEY = "files/contracts/0f8fad5b-d9cb-469f-a165-70867728950e";

/** What `run` threw, or `undefined` when it did not. */
async function thrown(run: () => unknown): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
}

function claims(over: Partial<LocalFileLinkClaims> = {}): LocalFileLinkClaims {
  return {
    key: KEY,
    method: "PUT",
    mimeType: "application/pdf",
    size: 10,
    expiresAt: 2_000_000_000,
    ...over,
  };
}

const NOW = 1_999_999_000;

describe("a local file link", () => {
  it("is honoured for the key, method and size it was signed for", () => {
    const token = signLocalFileLink(claims(), SECRET);
    expect(
      verifyLocalFileLink(token, { method: "PUT", size: 10, now: NOW }, SECRET)
    ).toEqual(claims());
  });

  it("is refused once expired, and honoured up to the second it expires", () => {
    const token = signLocalFileLink(claims({ expiresAt: NOW }), SECRET);
    expect(
      verifyLocalFileLink(token, { method: "PUT", now: NOW }, SECRET).key
    ).toBe(KEY);
    const late = thrownSync(() =>
      verifyLocalFileLink(token, { method: "PUT", now: NOW + 1 }, SECRET)
    );
    expect(NextlyError.isForbidden(late)).toBe(true);
  });

  it("is refused when its claims were altered, though each is a valid claim", () => {
    const token = signLocalFileLink(claims(), SECRET);
    const [, signature] = token.split(".");
    // The same signature over another key, a larger size, a later expiry.
    for (const altered of [
      claims({ key: "files/contracts/1f8fad5b-d9cb-469f-a165-70867728950e" }),
      claims({ size: 10_000 }),
      claims({ expiresAt: 2_100_000_000 }),
    ]) {
      const payload = Buffer.from(JSON.stringify(altered)).toString(
        "base64url"
      );
      const forged = `${payload}.${signature}`;
      expect(
        NextlyError.isForbidden(
          thrownSync(() =>
            verifyLocalFileLink(forged, { method: "PUT", now: NOW }, SECRET)
          )
        )
      ).toBe(true);
    }
    // A signature changed in one character, and one signed with another secret.
    const flipped = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
    const otherSecret = signLocalFileLink(
      claims(),
      "another-secret-of-thirty-two-characters!!"
    );
    for (const forged of [flipped, otherSecret, "no-dot", ".", ""]) {
      expect(
        NextlyError.isForbidden(
          thrownSync(() =>
            verifyLocalFileLink(forged, { method: "PUT", now: NOW }, SECRET)
          )
        )
      ).toBe(true);
    }
  });

  it("is refused for the other method", () => {
    const upload = signLocalFileLink(claims({ method: "PUT" }), SECRET);
    const download = signLocalFileLink(
      claims({ method: "GET", size: 0 }),
      SECRET
    );
    expect(
      NextlyError.isForbidden(
        thrownSync(() =>
          verifyLocalFileLink(upload, { method: "GET", now: NOW }, SECRET)
        )
      )
    ).toBe(true);
    expect(
      NextlyError.isForbidden(
        thrownSync(() =>
          verifyLocalFileLink(download, { method: "PUT", now: NOW }, SECRET)
        )
      )
    ).toBe(true);
    // Control: each is honoured for its own method.
    expect(
      verifyLocalFileLink(download, { method: "GET", now: NOW }, SECRET).method
    ).toBe("GET");
  });

  it("is refused for a size other than the one signed", () => {
    const token = signLocalFileLink(claims({ size: 10 }), SECRET);
    for (const size of [9, 11, 0]) {
      expect(
        NextlyError.isForbidden(
          thrownSync(() =>
            verifyLocalFileLink(
              token,
              { method: "PUT", size, now: NOW },
              SECRET
            )
          )
        )
      ).toBe(true);
    }
  });
});

function thrownSync(run: () => unknown): unknown {
  try {
    run();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("the local private store", () => {
  let dir: string;
  let root: string;
  let store: LocalPrivateStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "nextly-local-private-"));
    root = join(dir, ".nextly", "private");
    store = new LocalPrivateStore({ root, secret: () => SECRET });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Every file below the store's folder, by its path there. */
  async function filesOnDisk(): Promise<string[]> {
    const entries = await readdir(root, {
      recursive: true,
      withFileTypes: true,
    }).catch(() => []);
    return (
      entries
        .filter(entry => entry.isFile())
        // As storage keys, which always use `/`: on Windows the path joined
        // here uses `\`, and a key compared with it would never match.
        .map(entry =>
          relative(root, join(entry.parentPath, entry.name))
            .split(sep)
            .join("/")
        )
        .sort()
    );
  }

  /** A request body that sends `chunks`, then ends. */
  function body(...chunks: string[]): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }
        controller.close();
      },
    });
  }

  it("says it keeps files private, and forms no public address", async () => {
    expect(store.getInfo().supportsPrivateFiles).toBe(true);
    expect(
      NextlyError.isCode(
        thrownSync(() => store.getPublicUrl()),
        "CONFIGURATION_ERROR"
      )
    ).toBe(true);
    expect(
      NextlyError.isCode(
        await thrown(() => store.upload()),
        "CONFIGURATION_ERROR"
      )
    ).toBe(true);
  });

  it("keeps a file at its key below the private folder", async () => {
    await store.putPrivate(KEY, Buffer.from("%PDF-1.4"), {
      mimeType: "application/pdf",
    });
    expect((await readFile(join(root, KEY))).toString()).toBe("%PDF-1.4");
    expect(await store.head(KEY)).toMatchObject({ size: 8 });
    expect((await store.read(KEY))?.toString()).toBe("%PDF-1.4");
    const stream = await store.readStream(KEY);
    expect(await new Response(stream).text()).toBe("%PDF-1.4");
    await store.delete(KEY);
    expect(await store.head(KEY)).toBeNull();
    expect(await filesOnDisk()).toEqual([]);
  });

  it("refuses a key that leaves the folder or is not a plain path, before touching the disk", async () => {
    // A file just outside the folder, which a traversal would reach.
    await writeFile(join(dir, ".nextly", "outside"), "secret").catch(
      async () => {
        await mkdir(join(dir, ".nextly"), { recursive: true });
        await writeFile(join(dir, ".nextly", "outside"), "secret");
      }
    );
    for (const key of [
      "../outside",
      "files/../../outside",
      "/etc/passwd",
      "files//contracts/x",
      "files/./x",
      "files/.hidden",
      "files\\..\\..\\outside",
      "",
    ]) {
      for (const call of [
        () => store.read(key),
        () => store.head(key),
        () => store.readStream(key),
        () => store.delete(key),
        () => store.putPrivate(key, Buffer.from("x"), { mimeType: "a/b" }),
        () =>
          store.getPrivateUploadUrl(key, "a/b", {
            contentLength: 1,
            expiresIn: 60,
          }),
      ]) {
        expect(
          NextlyError.isCode(await thrown(call), "INTERNAL_ERROR"),
          key
        ).toBe(true);
      }
    }
    expect((await readFile(join(dir, ".nextly", "outside"))).toString()).toBe(
      "secret"
    );
    expect(await filesOnDisk()).toEqual([]);
  });

  it("takes exactly the signed size through an upload link", async () => {
    const link = await store.getPrivateUploadUrl(KEY, "application/pdf", {
      contentLength: 10,
      expiresIn: 9999,
    });
    expect(link.method).toBe("PUT");
    expect(link.uploadUrl).toMatch(/^\/admin\/api\/files\/local\/[^/]+$/);
    // Capped at five minutes whatever was asked.
    expect(link.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(300_000);
    const token = link.uploadUrl.split("/").pop() ?? "";
    const request = new Request("http://x.test/", {
      method: "PUT",
      body: body("%PDF-", "1.4xx"),
      duplex: "half",
    } as RequestInit);
    await store.receiveUpload(token, request);
    expect((await readFile(join(root, KEY))).toString()).toBe("%PDF-1.4xx");
    expect(await filesOnDisk()).toEqual([KEY]);
  });

  it("stops an upload the moment it passes the signed size, and leaves nothing", async () => {
    let pulled = 0;
    // A body that would go on forever: the write must stop it, not read it all.
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(4).fill(65));
      },
    });
    const error = await thrown(() => store.writeCounted(KEY, endless, 10));
    expect(NextlyError.isCode(error, "PAYLOAD_TOO_LARGE")).toBe(true);
    expect(pulled).toBeLessThan(10);
    expect(await filesOnDisk()).toEqual([]);
    expect(await readdir(join(root, "files", "contracts"))).toEqual([]);
  });

  it("refuses an upload shorter than signed, and leaves nothing", async () => {
    const error = await thrown(() => store.writeCounted(KEY, body("%PDF"), 10));
    expect(NextlyError.isValidation(error)).toBe(true);
    expect(await filesOnDisk()).toEqual([]);
  });

  it("refuses a Content-Length other than the signed size before reading the body", async () => {
    const link = await store.getPrivateUploadUrl(KEY, "application/pdf", {
      contentLength: 10,
      expiresIn: 60,
    });
    const token = link.uploadUrl.split("/").pop() ?? "";
    let read = false;
    const request = new Request("http://x.test/", {
      method: "PUT",
      headers: { "content-length": "11" },
      // No eager pull (high-water mark 0): a pull happens only when read.
      body: new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            read = true;
            controller.close();
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: "half",
    } as RequestInit);
    expect(
      NextlyError.isForbidden(
        await thrown(() => store.receiveUpload(token, request))
      )
    ).toBe(true);
    expect(read).toBe(false);
    expect(await filesOnDisk()).toEqual([]);
  });

  it("replaces a file whole: a reader during the write sees the old one, and a failed write keeps it", async () => {
    await store.putPrivate(KEY, Buffer.from("old file!!"), {
      mimeType: "application/pdf",
    });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let sent = 0;
    const slow = new ReadableStream<Uint8Array>({
      async pull(controller) {
        sent++;
        if (sent === 1) {
          controller.enqueue(new TextEncoder().encode("new "));
          return;
        }
        await held;
        controller.enqueue(new TextEncoder().encode("file!!"));
        controller.close();
      },
    });
    const writing = store.writeCounted(KEY, slow, 10);
    // Mid-write: the key still holds the whole old file, never "new ".
    await new Promise(resolve => setTimeout(resolve, 20));
    expect((await readFile(join(root, KEY))).toString()).toBe("old file!!");
    release();
    await writing;
    expect((await readFile(join(root, KEY))).toString()).toBe("new file!!");

    // A write that fails part-way leaves the file as it was, and no partial.
    const failing = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("bro"));
        controller.error(new Error("connection reset"));
      },
    });
    await expect(store.writeCounted(KEY, failing, 10)).rejects.toThrow();
    expect((await readFile(join(root, KEY))).toString()).toBe("new file!!");
    expect(await filesOnDisk()).toEqual([KEY]);
  });

  it("answers a download link with the file and how to answer it, and refuses it for an upload", async () => {
    await store.putPrivate(KEY, Buffer.from("%PDF-1.4"), {
      mimeType: "application/pdf",
    });
    const url = await store.getPrivateDownloadUrl(KEY, {
      expiresIn: 600,
      contentDisposition: 'attachment; filename="a.pdf"',
      contentType: "application/pdf",
    });
    const token = url.split("/").pop() ?? "";
    // Capped at a minute whatever was asked.
    const [payload] = token.split(".");
    const signed = JSON.parse(
      Buffer.from(payload, "base64url").toString()
    ) as LocalFileLinkClaims;
    expect(
      signed.expiresAt - Math.floor(Date.now() / 1000)
    ).toBeLessThanOrEqual(60);
    const opened = await store.openDownload(token);
    expect(opened).toMatchObject({
      size: 8,
      mimeType: "application/pdf",
      disposition: 'attachment; filename="a.pdf"',
    });
    expect(await new Response(opened?.stream).text()).toBe("%PDF-1.4");
    const request = new Request("http://x.test/", {
      method: "PUT",
      body: body("12345678"),
      duplex: "half",
    } as RequestInit);
    expect(
      NextlyError.isForbidden(
        await thrown(() => store.receiveUpload(token, request))
      )
    ).toBe(true);
    expect((await readFile(join(root, KEY))).toString()).toBe("%PDF-1.4");
  });
});
