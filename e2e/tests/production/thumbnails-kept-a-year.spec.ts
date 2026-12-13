import { expect, type APIRequestContext } from "@playwright/test";

import { test } from "../support/visible";
import { signIn } from "../support/production-sign-in";

import { dropFiles, pngBuffer } from "../support/media-files";

/**
 * An image's thumbnails are kept by the browser for a year, on a PRODUCTION
 * server, wherever they are drawn from.
 *
 * Every image upload stores three thumbnails beside the original: the 480 px
 * one a site reads (`thumbnailUrl`), and the admin's own 96 px and 320 px
 * WebP ones (`thumbnail96Url`, `thumbnail320Url`), which only the admin's
 * gated mount hands out. Each is stored under a generated key that never
 * names other bytes, so each may be kept for a year and never asked for
 * again: by any cache on the public uploads route a visitor reads, and by the
 * browser alone on the admin's mount, which draws local media through the
 * editor's session (`/admin/api/media/file/uploads/<key>`).
 *
 * Both are asked of a thumbnail whose file was stored before the server
 * started (an image the playground's seed uploads, which runs before `next
 * start`) and of one uploaded while it runs: a production server serves only
 * what `public/` held when it started, so the two reach their files by the
 * same route only if the route, not a static file, serves them.
 *
 * @module tests/production/thumbnails-kept-a-year
 */

/** An image the seed uploads before the server starts: a post's picture. */
const SEEDED_IMAGE = "sample-1.webp";

/** What the public uploads route says of a file under a generated key. */
const PUBLIC_FOR_A_YEAR = "public, max-age=31536000, immutable";

/** What the admin's gated mount says of a file under a generated key. */
const PRIVATE_FOR_A_YEAR = "private, max-age=31536000, immutable";

/** The gated mount's base, which the admin puts before a stored address. */
const GATED_FILE_BASE = "/admin/api/media/file";

// Each test signs in through the form first, and the first may meet a server
// that has only just started, so the default 30 s is too tight.
test.describe.configure({ timeout: 120_000 });

/** A media item as the admin's gated mount answers it, thumbnails included. */
interface AdminMediaItem {
  originalFilename: string;
  url: string;
  thumbnailUrl: string | null;
  thumbnail96Url: string | null;
  thumbnail320Url: string | null;
}

/** One stored thumbnail: its address and what its first bytes must be. */
interface Thumbnail {
  label: string;
  address: string;
  isItsFormat: (bytes: Buffer) => boolean;
}

/** A JPEG starts with its start-of-image marker. */
const isJpeg = (bytes: Buffer) =>
  bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));

/** A WebP is a RIFF container whose form type is `WEBP`. */
const isWebp = (bytes: Buffer) =>
  bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
  bytes.subarray(8, 12).toString("latin1") === "WEBP";

/** `name` as a regular expression matching it literally. */
function literal(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A generated key's address on the uploads route: the year and month, then a
 * UUID before the stored name. Only such an address names bytes that never
 * change, which is what a year's caching rests on.
 */
function generatedAddress(name: string): RegExp {
  return new RegExp(
    `^/uploads/\\d{4}/\\d{2}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-${literal(name)}$`
  );
}

/**
 * The item's three thumbnails, each at the generated address its stored name
 * says: `thumb_<name>` for the 480 px one, and `thumb_<box>_<stem>.webp` for
 * the admin's two.
 */
function thumbnailsOf(item: AdminMediaItem): Thumbnail[] {
  const name = item.originalFilename;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const expected = [
    {
      label: "480 px thumbnail",
      address: item.thumbnailUrl,
      stored: `thumb_${name}`,
      isItsFormat: isJpeg,
    },
    {
      label: "96 px admin thumbnail",
      address: item.thumbnail96Url,
      stored: `thumb_96_${stem}.webp`,
      isItsFormat: isWebp,
    },
    {
      label: "320 px admin thumbnail",
      address: item.thumbnail320Url,
      stored: `thumb_320_${stem}.webp`,
      isItsFormat: isWebp,
    },
  ];
  return expected.map(({ label, address, stored, isItsFormat }) => {
    expect(address, `${name}: its ${label}`).toMatch(generatedAddress(stored));
    return { label, address: address as string, isItsFormat };
  });
}

/**
 * Asks for each thumbnail as a visitor on the uploads route and as the
 * signed-in editor on the admin's mount, without following a redirect, so
 * the answer is the route's own: each must send the thumbnail's bytes and
 * say it may be kept for a year, publicly on the one and privately on the
 * other.
 */
async function expectKeptAYear(
  thumbnails: Thumbnail[],
  visitor: APIRequestContext,
  editor: APIRequestContext
): Promise<void> {
  for (const { label, address, isItsFormat } of thumbnails) {
    const served = await visitor.get(address, {
      headers: { cookie: "" },
      maxRedirects: 0,
    });
    expect(served.status(), `visitor GET ${address} (${label})`).toBe(200);
    expect(isItsFormat(await served.body()), `${label} bytes`).toBe(true);
    expect(
      served.headers()["cache-control"],
      `visitor GET ${address} (${label})`
    ).toBe(PUBLIC_FOR_A_YEAR);

    const mounted = `${GATED_FILE_BASE}${address}`;
    const drawn = await editor.get(mounted, { maxRedirects: 0 });
    expect(drawn.status(), `editor GET ${mounted} (${label})`).toBe(200);
    expect(isItsFormat(await drawn.body()), `${label} bytes`).toBe(true);
    expect(
      drawn.headers()["cache-control"],
      `editor GET ${mounted} (${label})`
    ).toBe(PRIVATE_FOR_A_YEAR);
  }
}

test("the thumbnails of an image stored before the server started are kept for a year", async ({
  page,
  request,
}) => {
  const editor = await signIn(page);

  // The admin's own list read, which carries the admin thumbnails.
  const listed = await editor.get(
    `/admin/api/media?search=${encodeURIComponent(SEEDED_IMAGE)}`
  );
  expect(listed.status()).toBe(200);
  const { items } = (await listed.json()) as { items: AdminMediaItem[] };
  const seeded = items.filter(item => item.originalFilename === SEEDED_IMAGE);
  expect(seeded, `the seed's ${SEEDED_IMAGE}`).toHaveLength(1);

  await expectKeptAYear(thumbnailsOf(seeded[0]), request, editor);
});

test("the thumbnails of an image uploaded after the server started are kept for a year", async ({
  page,
  request,
}) => {
  const editor = await signIn(page);

  await page.goto("/admin/media");
  // The upload's own answer, from the admin's mount, carries every
  // thumbnail's address, so each is asked for whether or not the library
  // draws it.
  const uploaded = page.waitForResponse(
    response =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/admin/api/media"
  );
  await dropFiles(page, [{ name: "kept-a-year.png", buffer: pngBuffer(60) }]);
  const answer = await uploaded;
  expect(answer.status()).toBe(201);
  const { item } = (await answer.json()) as { item: AdminMediaItem };
  expect(item.originalFilename).toBe("kept-a-year.png");

  await expectKeptAYear(thumbnailsOf(item), request, editor);
});
