/**
 * What an upload derives from an image, read from real output with the image
 * library this install uses: the admin-only thumbnails are the whole image
 * fitted inside 96 and 320 px squares, never enlarged, in WebP, transparency
 * kept; the main color is the picture's dominant one; and the 480 px
 * thumbnail made from the same decode is the file `generateThumbnail` makes,
 * byte for byte.
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { ImageProcessor } from "../image-processor";

const processor = new ImageProcessor({ loader: async () => sharp });

const flat = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();

/** A PNG transparent everywhere but an opaque square in its middle. */
const transparent = () =>
  sharp({
    create: {
      width: 400,
      height: 400,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      {
        input: {
          create: {
            width: 200,
            height: 200,
            channels: 4,
            background: { r: 30, g: 140, b: 60, alpha: 1 },
          },
        },
        left: 100,
        top: 100,
      },
    ])
    .png()
    .toBuffer();

/** A photo-like JPEG: mostly blue sky with a red roof in one corner. */
const mostlyBlue = () =>
  sharp({
    create: { width: 900, height: 600, channels: 3, background: "#2a5fc4" },
  })
    .composite([
      {
        input: {
          create: {
            width: 220,
            height: 160,
            channels: 3,
            background: "#c4302a",
          },
        },
        left: 40,
        top: 400,
      },
    ])
    .jpeg({ quality: 90 })
    .toBuffer();

async function derivativesOf(buffer: Buffer) {
  const made = await processor.uploadDerivatives(buffer);
  if (!made) throw new Error("expected image processing");
  return made;
}

/** An admin thumbnail as the bytes say it is, not as the processor reports it. */
async function adminThumbnail(buffer: Buffer, box: 96 | 320) {
  const file = (await derivativesOf(buffer)).adminThumbnails[box];
  if (!file) throw new Error(`no ${box} px thumbnail`);
  const meta = await sharp(file.buffer).metadata();
  return { file, meta };
}

/** A `#rrggbb` color as its channels. */
function channels(hex: string | null): [number, number, number] {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  const value = Number.parseInt(String(hex).slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

describe("an upload's admin thumbnails", () => {
  it("fits a wide image inside each square, whole, in WebP", async () => {
    const wide = await flat(2000, 500, "#3a7");
    for (const [box, size] of [
      [96, [96, 24]],
      [320, [320, 80]],
    ] as const) {
      const { meta } = await adminThumbnail(wide, box);
      expect(meta.format).toBe("webp");
      expect([meta.width, meta.height]).toEqual(size);
    }
  });

  it("fits a tall image inside each square, whole", async () => {
    const tall = await flat(600, 2400, "#3a7");
    expect(
      [
        (await adminThumbnail(tall, 96)).meta,
        (await adminThumbnail(tall, 320)).meta,
      ].map(meta => [meta.width, meta.height])
    ).toEqual([
      [24, 96],
      [80, 320],
    ]);
  });

  it("never enlarges an image smaller than the square", async () => {
    const small = await flat(60, 40, "#3a7");
    for (const box of [96, 320] as const) {
      const { meta } = await adminThumbnail(small, box);
      expect([meta.width, meta.height]).toEqual([60, 40]);
    }
  });

  it("keeps a transparent PNG's transparency", async () => {
    const png = await transparent();
    for (const box of [96, 320] as const) {
      const { file, meta } = await adminThumbnail(png, box);
      expect(meta.format).toBe("webp");
      expect(meta.hasAlpha).toBe(true);
      // A corner was transparent in the original and is still: alpha 0.
      const { data, info } = await sharp(file.buffer)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info.channels).toBe(4);
      expect(data[3]).toBe(0);
      // The middle is still opaque.
      const middle =
        (Math.floor(info.height / 2) * info.width +
          Math.floor(info.width / 2)) *
        4;
      expect(data[middle + 3]).toBe(255);
    }
  });
});

describe("an upload's main color", () => {
  it("is red for a solid red image", async () => {
    const [r, g, b] = channels(
      (await derivativesOf(await flat(300, 200, "#ff0000"))).mainColor
    );
    expect(r).toBeGreaterThan(200);
    expect(g).toBeLessThan(40);
    expect(b).toBeLessThan(40);
  });

  it("is the blue of a mostly blue photo, not the red in its corner", async () => {
    const [r, g, b] = channels(
      (await derivativesOf(await mostlyBlue())).mainColor
    );
    expect(b).toBeGreaterThan(150);
    expect(b).toBeGreaterThan(r + 80);
    expect(g).toBeLessThan(b);
  });
});

describe("a transparent picture's main color", () => {
  it("is the color of what shows, not of the transparent pixels around it", async () => {
    // Three quarters of the picture is transparent black; what shows is green.
    const [r, g, b] = channels(
      (await derivativesOf(await transparent())).mainColor
    );
    expect(g).toBeGreaterThan(100);
    expect(g).toBeGreaterThan(r + 60);
    expect(g).toBeGreaterThan(b + 40);
  });
});

describe("a photo a phone turned in its EXIF", () => {
  /** A JPEG stored 600 wide and 300 tall, to be shown turned a quarter: 300 by 600. */
  const turned = () =>
    sharp({
      create: { width: 600, height: 300, channels: 3, background: "#4a7" },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();

  it("gets every thumbnail upright, tall as it is shown", async () => {
    const made = await derivativesOf(await turned());
    const sizes = await Promise.all(
      [made.thumbnail, made.adminThumbnails[96], made.adminThumbnails[320]].map(
        async file => {
          if (!file) throw new Error("a thumbnail is missing");
          const meta = await sharp(file.buffer).metadata();
          return [meta.width, meta.height];
        }
      )
    );
    expect(sizes).toEqual([
      [240, 480],
      [48, 96],
      [160, 320],
    ]);
  });
});

describe("the 480 px thumbnail made from the same decode", () => {
  it("is the file generateThumbnail makes, byte for byte", async () => {
    const images = [
      await mostlyBlue(),
      await transparent(),
      await flat(2000, 500, "#3a7"),
      await flat(60, 40, "#3a7"),
      await sharp({
        create: { width: 700, height: 500, channels: 3, background: "#777" },
      })
        .greyscale()
        .png()
        .toBuffer(),
    ];
    for (const image of images) {
      const today = await processor.generateThumbnail(image);
      const made = (await derivativesOf(image)).thumbnail;
      expect(made?.buffer.equals(today?.buffer ?? Buffer.alloc(0))).toBe(true);
      expect(made?.metadata).toEqual(today?.metadata);
    }
  });
});

describe("an upload's derived files without image processing", () => {
  it("are none: the processor answers null", async () => {
    const none = new ImageProcessor({ loader: async () => null });
    expect(await none.uploadDerivatives(await flat(10, 10, "#3a7"))).toBeNull();
  });

  it("name every part failed when the image cannot be decoded", async () => {
    const made = await derivativesOf(Buffer.from("not an image"));
    expect(made).toEqual({
      thumbnail: null,
      adminThumbnails: {},
      mainColor: null,
      failed: ["thumbnail", "thumbnail96", "thumbnail320", "mainColor"],
    });
  });
});
