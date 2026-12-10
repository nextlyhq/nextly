import { beforeEach, describe, expect, it, vi } from "vitest";

// `TestDb` is the fixture's own return type (`Awaited<ReturnType<typeof
// createTestDb>>`), so this annotation tracks the helper instead of
// restating its shape.
import {
  createTestDb,
  testLogger,
  type TestDb,
} from "../../__tests__/fixtures/db";
import { addRetiredImageSizes } from "../../__tests__/helpers/retired-image-sizes";
import { resetNoImageProcessingWarningForTests } from "../../storage/image-processor";
import { MediaService } from "../media";
import { storeAdminThumbnails } from "../media/upload-derivatives";
import type { UploadOptions } from "../../storage/types";

const mockStorageUpload = vi.fn().mockResolvedValue({
  url: "https://test.com/test-image.jpg",
  path: "test-image.jpg",
});
const mockStorageDelete = vi.fn().mockResolvedValue(undefined);
const mockStorageExists = vi.fn().mockResolvedValue(true);
const mockStorageGetPublicUrl = vi.fn(
  (path: string) => `https://test.com/${path}`
);
const mockStorageGetType = vi.fn().mockReturnValue("local");

const mockIsValidImage = vi.fn().mockResolvedValue(true);
const mockGetDimensions = vi
  .fn()
  .mockResolvedValue({ width: 1920, height: 1080 });
const mockGenerateThumbnail = vi.fn().mockResolvedValue({
  buffer: Buffer.from("thumbnail"),
  metadata: { width: 300, height: 300, format: "jpeg" },
});
/** What a processor derives from an image: every part made. */
const allDerived = () => ({
  thumbnail: {
    buffer: Buffer.from("thumbnail"),
    metadata: { width: 300, height: 300, format: "jpeg", size: 9 },
  },
  adminThumbnails: {
    96: {
      buffer: Buffer.from("thumbnail-96"),
      metadata: { width: 96, height: 54, format: "webp", size: 12 },
    },
    320: {
      buffer: Buffer.from("thumbnail-320"),
      metadata: { width: 320, height: 180, format: "webp", size: 13 },
    },
  },
  mainColor: "#336699",
  failed: [] as string[],
});
const mockUploadDerivatives = vi.fn().mockResolvedValue(allDerived());
const mockOptimizeImage = vi.fn().mockResolvedValue({
  buffer: Buffer.from("optimized"),
  metadata: { width: 1920, height: 1080, format: "webp" },
});

// A size cutter and a readable adapter, so a service that still cut sizes at
// upload, or again when the focus point moves, would reach them and show it.
// Hoisted, because the module factory below reads it as the module loads.
const mockGenerateImageSizes = vi.hoisted(() =>
  vi.fn(
    async (
      _buffer: Buffer,
      filename: string,
      _sizes: unknown,
      upload: (b: Buffer, o: { filename: string; mimeType: string }) => unknown
    ) => {
      await upload(Buffer.from("card"), {
        filename: `card_${filename}`,
        mimeType: "image/webp",
      });
      return {
        card: { url: "https://test.com/card.webp", path: "card.webp" },
      };
    }
  )
);
const mockAdapterRead = vi.fn().mockResolvedValue(Buffer.from("original"));

vi.mock("@nextly/storage", () => ({
  getMediaStorage: vi.fn(() => ({
    upload: mockStorageUpload,
    delete: mockStorageDelete,
    exists: mockStorageExists,
    getPublicUrl: mockStorageGetPublicUrl,
    getStorageType: mockStorageGetType,
    getAdapterForCollection: () => ({ read: mockAdapterRead }),
  })),
  generateImageSizes: mockGenerateImageSizes,
  getImageProcessor: vi.fn(() => ({
    isValidImage: mockIsValidImage,
    getDimensions: mockGetDimensions,
    generateThumbnail: mockGenerateThumbnail,
    uploadDerivatives: mockUploadDerivatives,
    optimizeImage: mockOptimizeImage,
  })),
  // Pass-through retry utilities (don't mock, use real implementation)
  withRetry: vi.fn(async (fn, _options) => fn()),
  isTransientError: vi.fn(() => false),
}));

describe("MediaService", () => {
  let testDb: TestDb;
  let mediaService: MediaService;
  let testUserId: string;

  beforeEach(async () => {
    mockStorageUpload.mockClear();
    mockStorageUpload.mockResolvedValue({
      url: "https://test.com/test-image.jpg",
      path: "test-image.jpg",
    });
    mockStorageDelete.mockClear();
    mockStorageDelete.mockResolvedValue(undefined);
    mockStorageExists.mockClear();
    mockStorageExists.mockResolvedValue(true);
    mockStorageGetPublicUrl.mockClear();
    mockStorageGetType.mockClear();
    mockIsValidImage.mockClear();
    mockIsValidImage.mockResolvedValue(true);
    mockGetDimensions.mockClear();
    mockGetDimensions.mockResolvedValue({ width: 1920, height: 1080 });
    mockGenerateThumbnail.mockClear();
    mockGenerateThumbnail.mockResolvedValue({
      buffer: Buffer.from("thumbnail"),
      metadata: { width: 300, height: 300, format: "jpeg" },
    });
    mockUploadDerivatives.mockClear();
    mockUploadDerivatives.mockResolvedValue(allDerived());
    mockOptimizeImage.mockClear();

    testDb = await createTestDb();
    mediaService = new MediaService(testDb.adapter, testLogger);

    testUserId = "test-user-001";
    await testDb.db.insert(testDb.schema.users).values({
      id: testUserId,
      email: "test@example.com",
      name: "Test User",
      passwordHash: "hash",
    });
  });

  describe("listMedia", () => {
    beforeEach(async () => {
      const now = new Date();
      await testDb.db.insert(testDb.schema.media).values([
        {
          id: "media-001",
          filename: "photo1.jpg",
          originalFilename: "vacation-photo.jpg",
          mimeType: "image/jpeg",
          size: 1024000,
          width: 1920,
          height: 1080,
          duration: null,
          url: "https://test.com/photo1.jpg",
          thumbnailUrl: "https://test.com/thumb_photo1.jpg",
          altText: "Vacation photo",
          caption: null,
          tags: null,
          uploadedBy: testUserId,
          uploadedAt: now,
          updatedAt: now,
        },
        {
          id: "media-002",
          filename: "document.pdf",
          originalFilename: "report.pdf",
          mimeType: "application/pdf",
          size: 512000,
          width: null,
          height: null,
          duration: null,
          url: "https://test.com/document.pdf",
          thumbnailUrl: null,
          altText: null,
          caption: null,
          tags: null,
          uploadedBy: testUserId,
          uploadedAt: new Date(now.getTime() + 1000),
          updatedAt: new Date(now.getTime() + 1000),
        },
        {
          id: "media-003",
          filename: "beach.jpg",
          originalFilename: "beach-sunset.jpg",
          mimeType: "image/jpeg",
          size: 2048000,
          width: 3840,
          height: 2160,
          duration: null,
          url: "https://test.com/beach.jpg",
          thumbnailUrl: "https://test.com/thumb_beach.jpg",
          altText: "Beach sunset",
          caption: "Beautiful sunset at the beach",
          tags: null,
          uploadedBy: testUserId,
          uploadedAt: new Date(now.getTime() + 2000),
          updatedAt: new Date(now.getTime() + 2000),
        },
      ]);
    });

    it("should list all media with default pagination", async () => {
      const result = await mediaService.listMedia();

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(200);
      expect(result.data).toHaveLength(3);
      expect(result.meta).toEqual({
        total: 3,
        page: 1,
        limit: 24,
        totalPages: 1,
      });
    });

    it("should support pagination", async () => {
      const result = await mediaService.listMedia({ page: 1, limit: 2 });

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(2);
      expect(result.meta).toEqual({
        total: 3,
        page: 1,
        limit: 2,
        totalPages: 2,
      });
    });

    it("should search by filename and altText", async () => {
      const result = await mediaService.listMedia({ search: "beach" });

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      expect(result.data![0].id).toBe("media-003");
    });

    it("should filter by media type", async () => {
      const result = await mediaService.listMedia({ type: "image" });

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(2);
      expect(result.data!.every(m => m.mimeType.startsWith("image/"))).toBe(
        true
      );
    });

    it("should support sorting", async () => {
      const result = await mediaService.listMedia({
        sortBy: "size",
        sortOrder: "desc",
      });

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(3);
      expect(result.data![0].id).toBe("media-003");
    });
  });

  describe("getMediaById", () => {
    let mediaId: string;

    beforeEach(async () => {
      mediaId = "media-get-001";
      await testDb.db.insert(testDb.schema.media).values({
        id: mediaId,
        filename: "test.jpg",
        originalFilename: "test.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        width: 1920,
        height: 1080,
        duration: null,
        url: "https://test.com/test.jpg",
        thumbnailUrl: null,
        altText: null,
        caption: null,
        tags: null,
        uploadedBy: testUserId,
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });
    });

    it("should retrieve media by ID", async () => {
      const result = await mediaService.getMediaById(mediaId);

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(200);
      expect(result.data).toBeDefined();
      expect(result.data!.id).toBe(mediaId);
      expect(result.data!.filename).toBe("test.jpg");
    });

    it("should return 404 for non-existent media", async () => {
      const result = await mediaService.getMediaById("non-existent-id");

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(404);
      expect(result.message).toBe("Media not found");
      expect(result.data).toBeNull();
    });
  });

  describe("uploadMedia", () => {
    it("should upload image with thumbnail generation", async () => {
      const buffer = Buffer.from("fake-image-data");
      const result = await mediaService.uploadMedia({
        file: buffer,
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(201);
      expect(result.message).toBe("Media uploaded successfully");
      expect(result.data).toBeDefined();
      expect(result.data!.filename).toBe("test-image.jpg");
      expect(result.data!.originalFilename).toBe("photo.jpg");
      expect(result.data!.width).toBe(1920);
      expect(result.data!.height).toBe(1080);
      expect(result.data!.thumbnailUrl).toBeDefined();

      // The original, its 480 px thumbnail and the two admin thumbnails.
      expect(mockStorageUpload).toHaveBeenCalledTimes(4);

      expect(mockIsValidImage).toHaveBeenCalledWith(buffer);
      expect(mockGetDimensions).toHaveBeenCalledWith(buffer);
      expect(mockUploadDerivatives).toHaveBeenCalledWith(buffer);
    });

    it("asks the storage to keep the three thumbnails as immutable, and the original as it is configured", async () => {
      await mediaService.uploadMedia({
        file: Buffer.from("fake-image-data"),
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        uploadedBy: testUserId,
      });

      // Every stored file by name, with what it asked of the storage.
      const asked = Object.fromEntries(
        mockStorageUpload.mock.calls.map(call => {
          const options = call[1] as { filename: string; immutable?: boolean };
          return [options.filename, options.immutable];
        })
      );
      expect(asked).toEqual({
        "photo.jpg": undefined,
        "thumb_photo.jpg": true,
        "thumb_96_photo.webp": true,
        "thumb_320_photo.webp": true,
      });
    });

    it("should upload non-image files without thumbnail", async () => {
      const buffer = Buffer.from("fake-pdf-data");
      const result = await mediaService.uploadMedia({
        file: buffer,
        filename: "document.pdf",
        mimeType: "application/pdf",
        size: 512000,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(201);
      expect(result.data!.thumbnailUrl).toBeNull();

      expect(mockStorageUpload).toHaveBeenCalledTimes(1);

      expect(mockIsValidImage).not.toHaveBeenCalled();
      expect(mockGetDimensions).not.toHaveBeenCalled();
      expect(mockUploadDerivatives).not.toHaveBeenCalled();
    });

    it("should reject files exceeding size limit", async () => {
      // Real bytes: the gate measures the buffer rather than reading the
      // `size` beside it, so a small buffer declaring 11MB is now accepted.
      const buffer = Buffer.alloc(11 * 1024 * 1024);
      const result = await mediaService.uploadMedia({
        file: buffer,
        filename: "large.jpg",
        mimeType: "image/jpeg",
        size: 11 * 1024 * 1024, // 11MB (exceeds 10MB limit)
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(400);
      expect(result.message).toContain("File too large");
      expect(result.data).toBeNull();
    });

    it("refuses by the BYTES, not by the size the caller declared", async () => {
      /*
       * `uploadMedia` is exported, so the buffer and the `size` beside it are
       * two claims a caller can make disagree. Trusting the declared one let a
       * caller past a cap its bytes exceeded, and wrote a row that misdescribed
       * its own object — which every later reader then has to distrust.
       */
      const result = await mediaService.uploadMedia({
        file: Buffer.alloc(11 * 1024 * 1024),
        filename: "big.jpg",
        mimeType: "image/jpeg",
        // Declared as one byte.
        size: 1,
        uploadedBy: testUserId,
      });

      expect(result.statusCode).toBe(400);
      expect(result.message).toContain("File too large");
    });

    it("records the size of the bytes it stored, not the declared one", async () => {
      /*
       * Declared deliberately UNEQUAL to the buffer. A row that repeated the
       * caller's number would describe an object that is not there, and this
       * harness writes a real row, so the persisted value is observable.
       */
      const buffer = Buffer.from("a short but honest payload");
      const result = await mediaService.uploadMedia({
        file: buffer,
        filename: "small.jpg",
        mimeType: "image/jpeg",
        size: 999_999,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      expect(buffer.length).not.toBe(999_999);
      expect(result.data?.size).toBe(buffer.length);
    });

    it("should reject invalid image files", async () => {
      // "invalid" is a POSITIVE finding that the buffer is not an image, which
      // is the only validity result that may refuse an upload.
      mockIsValidImage.mockResolvedValueOnce("invalid");

      const buffer = Buffer.from("corrupted-image");
      const result = await mediaService.uploadMedia({
        file: buffer,
        filename: "corrupted.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(400);
      expect(result.message).toBe("Invalid image file");
      expect(result.data).toBeNull();
    });

    it("accepts the upload when image processing is unavailable", async () => {
      // "unknown" means this install has no image processing, so the check
      // never ran. Refusing on it would answer "Invalid image file" to a user
      // whose file is fine, blaming them for a package missing from the
      // server -- and the magic-byte gate has already accepted the upload.
      mockIsValidImage.mockResolvedValueOnce("unknown");

      const buffer = Buffer.from("a perfectly good image");
      const result = await mediaService.uploadMedia({
        file: buffer,
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024,
        uploadedBy: testUserId,
      });

      expect(result.message).not.toBe("Invalid image file");
    });

    it("should continue upload if thumbnail generation fails", async () => {
      mockUploadDerivatives.mockRejectedValueOnce(
        new Error("Thumbnail generation failed")
      );

      const buffer = Buffer.from("image-data");
      const result = await mediaService.uploadMedia({
        file: buffer,
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(201);
      expect(result.data!.thumbnailUrl).toBeNull();
    });

    it("logs a failed thumbnail without the signed URL's credentials", async () => {
      // A storage error commonly quotes the signed URL it was refused at; the
      // warning keeps the location and drops the key and signature.
      const warn = vi.spyOn(testLogger, "warn");
      mockUploadDerivatives.mockRejectedValueOnce(
        new Error(
          "refused https://key-id:key-secret@bucket.example/t.jpg?X-Amz-Signature=signed-secret"
        )
      );

      const result = await mediaService.uploadMedia({
        file: Buffer.from("image-data"),
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain("Thumbnail generation failed");
      expect(logged).toContain("bucket.example/t.jpg");
      expect(logged).not.toMatch(/secret/);
      warn.mockRestore();
    });

    it("records the admin thumbnails and main color, and hands none of them out", async () => {
      mockStorageUpload.mockImplementation(
        async (_buffer: Buffer, options: { filename: string }) => ({
          url: `https://test.com/${options.filename}`,
          path: options.filename,
        })
      );
      const result = await mediaService.uploadMedia({
        file: Buffer.from("image-data"),
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      const row = testDb.sqlite
        .prepare(
          'SELECT "thumbnail_96_url" AS a, "thumbnail_320_url" AS b, "main_color" AS c FROM "media" WHERE "id" = ?'
        )
        .get(result.data!.id) as { a: unknown; b: unknown; c: unknown };
      expect(row).toEqual({
        a: "https://test.com/thumb_96_photo.webp",
        b: "https://test.com/thumb_320_photo.webp",
        c: "#336699",
      });
      // The answer is the published media shape: the admin's fields are its own.
      for (const field of ["thumbnail96Url", "thumbnail320Url", "mainColor"]) {
        expect(field in (result.data as object)).toBe(false);
      }
    });

    it("stores the upload without a part that could not be made, naming the item", async () => {
      mockStorageUpload.mockImplementation(
        async (_buffer: Buffer, options: { filename: string }) => ({
          url: `https://test.com/${options.filename}`,
          path: options.filename,
        })
      );
      const made = allDerived();
      mockUploadDerivatives.mockResolvedValueOnce({
        ...made,
        adminThumbnails: { 320: made.adminThumbnails[320] },
        failed: ["thumbnail96"],
      });
      const warn = vi.spyOn(testLogger, "warn");

      const result = await mediaService.uploadMedia({
        file: Buffer.from("image-data"),
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      const stored = mockStorageUpload.mock.calls.map(
        call => (call[1] as { filename: string }).filename
      );
      expect(stored.sort()).toEqual([
        "photo.jpg",
        "thumb_320_photo.webp",
        "thumb_photo.jpg",
      ]);
      const row = testDb.sqlite
        .prepare(
          'SELECT "thumbnail_96_url" AS a, "thumbnail_320_url" AS b FROM "media" WHERE "id" = ?'
        )
        .get(result.data!.id) as { a: unknown; b: unknown };
      expect(row).toEqual({
        a: null,
        b: "https://test.com/thumb_320_photo.webp",
      });
      const warned = warn.mock.calls.map(call => String(call[0]));
      expect(
        warned.some(
          line =>
            line.includes("96 px admin thumbnail") &&
            line.includes(result.data!.id)
        )
      ).toBe(true);
      warn.mockRestore();
    });

    it("says once per server start that no thumbnails are made without image processing", async () => {
      resetNoImageProcessingWarningForTests();
      mockUploadDerivatives.mockResolvedValue(null);
      const warn = vi.spyOn(testLogger, "warn");

      for (const filename of ["one.jpg", "two.jpg"]) {
        const result = await mediaService.uploadMedia({
          file: Buffer.from("image-data"),
          filename,
          mimeType: "image/jpeg",
          size: 1024,
          uploadedBy: testUserId,
        });
        expect(result.success).toBe(true);
        expect(result.data!.thumbnailUrl).toBeNull();
      }

      const said = warn.mock.calls.filter(call =>
        String(call[0]).includes("No image processing")
      );
      expect(said).toHaveLength(1);
      expect(String(said[0][0])).toContain("load their originals");
      expect(String(said[0][0])).toContain("npm install sharp");
      warn.mockRestore();
      resetNoImageProcessingWarningForTests();
    });

    it("should handle storage upload errors", async () => {
      // The original's upload fails; its thumbnails stored before it do not.
      mockStorageUpload.mockImplementation(
        async (_buffer: Buffer, options: { filename: string }) => {
          if (options.filename === "photo.jpg") {
            throw new Error("Storage upload failed");
          }
          return {
            url: `https://test.com/${options.filename}`,
            path: options.filename,
          };
        }
      );

      const buffer = Buffer.from("image-data");
      const result = await mediaService.uploadMedia({
        file: buffer,
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(500);
      expect(result.message).toBe("Failed to upload media");
      expect(result.data).toBeNull();
      // The thumbnails it stored before the original are removed again.
      expect(
        mockStorageDelete.mock.calls.map(call => String(call[0])).sort()
      ).toEqual([
        "thumb_320_photo.webp",
        "thumb_96_photo.webp",
        "thumb_photo.jpg",
      ]);
    });

    it("removes the stored thumbnails when the record cannot be written", async () => {
      mockStorageUpload.mockImplementation(
        async (_buffer: Buffer, options: { filename: string }) => ({
          url: `https://test.com/${options.filename}`,
          path: options.filename,
        })
      );
      const insert = vi
        .spyOn(testDb.adapter, "transaction")
        .mockRejectedValueOnce(new Error("database refused the insert"));

      const result = await mediaService.uploadMedia({
        file: Buffer.from("image-data"),
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(false);
      expect(
        mockStorageDelete.mock.calls.map(call => String(call[0])).sort()
      ).toEqual([
        "thumb_320_photo.webp",
        "thumb_96_photo.webp",
        "thumb_photo.jpg",
      ]);
      insert.mockRestore();
    });

    it("says once, not once a part, that an image could not be made into anything", async () => {
      mockUploadDerivatives.mockResolvedValueOnce({
        thumbnail: null,
        adminThumbnails: {},
        mainColor: null,
        failed: ["thumbnail", "thumbnail96", "thumbnail320", "mainColor"],
      });
      const warn = vi.spyOn(testLogger, "warn");

      const result = await mediaService.uploadMedia({
        file: Buffer.from("image-data"),
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      const said = warn.mock.calls
        .map(call => String(call[0]))
        .filter(line => line.includes("Could not make"));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(result.data!.id);
      warn.mockRestore();
    });
  });

  describe("updateMedia", () => {
    let mediaId: string;

    beforeEach(async () => {
      mediaId = "media-update-001";
      await testDb.db.insert(testDb.schema.media).values({
        id: mediaId,
        filename: "test.jpg",
        originalFilename: "test.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        width: 1920,
        height: 1080,
        duration: null,
        url: "https://test.com/test.jpg",
        thumbnailUrl: null,
        altText: null,
        caption: null,
        tags: null,
        uploadedBy: testUserId,
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });
    });

    it("should update media metadata", async () => {
      const result = await mediaService.updateMedia(mediaId, {
        altText: "Updated alt text",
        caption: "Updated caption",
        tags: "tag1,tag2",
      });

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(200);
      expect(result.message).toBe("Media updated successfully");
      expect(result.data!.altText).toBe("Updated alt text");
      expect(result.data!.caption).toBe("Updated caption");
      expect(result.data!.tags).toBe("tag1,tag2");
    });

    it("should return 404 for non-existent media", async () => {
      const result = await mediaService.updateMedia("non-existent-id", {
        altText: "New alt text",
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(404);
      expect(result.message).toBe("Media not found");
      expect(result.data).toBeNull();
    });
  });

  // Image sizes are no longer made or read. On a database from before then,
  // a size defined then is still a row in `image_sizes`, and an item stored
  // then still holds its `sizes`: neither is used, and neither is touched.
  describe("image sizes", () => {
    const STORED_SIZES = {
      card: { url: "https://test.com/old-card.webp", path: "old-card.webp" },
    };

    beforeEach(async () => {
      mockGenerateImageSizes.mockClear();
      mockAdapterRead.mockClear();
      // The retired column and table, as a database from before has them.
      await addRetiredImageSizes("sqlite", statement =>
        testDb.sqlite.exec(statement)
      );
      await testDb.db.insert(testDb.schema.media).values({
        id: "media-with-sizes",
        filename: "old.jpg",
        originalFilename: "old.jpg",
        mimeType: "image/jpeg",
        size: 1024,
        width: 800,
        height: 600,
        url: "https://test.com/old.jpg",
        thumbnailUrl: "https://test.com/thumb_old.jpg",
        uploadedBy: testUserId,
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });
      testDb.sqlite
        .prepare('UPDATE "media" SET "sizes" = ? WHERE "id" = ?')
        .run(JSON.stringify(STORED_SIZES), "media-with-sizes");
    });

    /** The row as the table holds it, the retired `sizes` included. */
    async function storedRow(id: string) {
      return testDb.sqlite
        .prepare(
          'SELECT "focal_x" AS "focalX", "focal_y" AS "focalY", "sizes" FROM "media" WHERE "id" = ?'
        )
        .get(id) as
        | { focalX: number | null; focalY: number | null; sizes: unknown }
        | undefined;
    }

    it("stores an uploaded image's original, its thumbnail and two admin thumbnails, and no sizes", async () => {
      const result = await mediaService.uploadMedia({
        file: Buffer.from("fake-image-data"),
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1024,
        uploadedBy: testUserId,
      });

      expect(result.success).toBe(true);
      const stored = mockStorageUpload.mock.calls.map(
        call => (call[1] as { filename: string }).filename
      );
      expect(stored.sort()).toEqual([
        "photo.jpg",
        "thumb_320_photo.webp",
        "thumb_96_photo.webp",
        "thumb_photo.jpg",
      ]);
      expect(mockGenerateImageSizes).not.toHaveBeenCalled();
      expect("sizes" in (result.data as object)).toBe(false);
      expect((await storedRow(result.data!.id))?.sizes ?? null).toBeNull();
    });

    it("saves a moved focus point and stores no file", async () => {
      const result = await mediaService.updateMedia("media-with-sizes", {
        focalX: 20,
        focalY: 30,
      });

      expect(result.success).toBe(true);
      expect(mockStorageUpload).not.toHaveBeenCalled();
      expect(mockStorageDelete).not.toHaveBeenCalled();
      expect(mockAdapterRead).not.toHaveBeenCalled();
      expect("sizes" in (result.data as object)).toBe(false);
      const row = await storedRow("media-with-sizes");
      expect([row?.focalX, row?.focalY]).toEqual([20, 30]);
      // The stored sizes are left exactly as they were, for the command that
      // removes their files to find.
      expect(JSON.parse(String(row?.sizes))).toEqual(STORED_SIZES);
    });

    it("leaves stored sizes out of what it reads", async () => {
      const one = await mediaService.getMediaById("media-with-sizes");
      const list = await mediaService.listMedia();

      expect(one.data?.id).toBe("media-with-sizes");
      expect("sizes" in (one.data as object)).toBe(false);
      const listed = list.data?.find(item => item.id === "media-with-sizes");
      expect(listed).toBeDefined();
      expect("sizes" in (listed as object)).toBe(false);
      // Still stored: reading leaves the column alone.
      expect((await storedRow("media-with-sizes"))?.sizes).toBe(
        JSON.stringify(STORED_SIZES)
      );
    });
  });

  describe("deleteMedia", () => {
    it("should delete media with thumbnail cleanup", async () => {
      const mediaId = "media-delete-001";
      // Stored as adapters store files, in a date folder with a key of each
      // one's own: a path with no folder is the one case where the end of
      // the thumbnail's URL happens to be its path.
      await testDb.db.insert(testDb.schema.media).values({
        id: mediaId,
        filename: "2026/10/a1-test.jpg",
        originalFilename: "test.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        width: 1920,
        height: 1080,
        duration: null,
        url: "https://test.com/2026/10/a1-test.jpg",
        thumbnailUrl: "https://test.com/2026/10/b2-thumb_test.jpg",
        altText: null,
        caption: null,
        tags: null,
        uploadedBy: testUserId,
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await mediaService.deleteMedia(mediaId);

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(200);
      expect(result.message).toBe("Media deleted successfully");

      expect(mockStorageDelete).toHaveBeenCalledTimes(2);
      // The bucket travels with the path: `storage.delete(path, "media")`.
      // A single-argument assertion passes only while the call has exactly one,
      // so it silently stopped describing this call when the bucket was added.
      expect(mockStorageDelete).toHaveBeenCalledWith(
        "2026/10/a1-test.jpg",
        "media"
      );
      expect(mockStorageDelete).toHaveBeenCalledWith(
        "2026/10/b2-thumb_test.jpg",
        "media"
      );

      const check = await mediaService.getMediaById(mediaId);
      expect(check.success).toBe(false);
      expect(check.statusCode).toBe(404);
    });

    it("should return 404 for non-existent media", async () => {
      const result = await mediaService.deleteMedia("non-existent-id");

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(404);
      expect(result.message).toBe("Media not found");
    });

    it("should continue deletion even if storage cleanup fails", async () => {
      mockStorageDelete.mockRejectedValueOnce(
        new Error("Storage delete failed")
      );

      const mediaId = "media-delete-002";
      await testDb.db.insert(testDb.schema.media).values({
        id: mediaId,
        filename: "test.jpg",
        originalFilename: "test.jpg",
        mimeType: "image/jpeg",
        size: 1024000,
        width: null,
        height: null,
        duration: null,
        url: "https://test.com/test.jpg",
        thumbnailUrl: null,
        altText: null,
        caption: null,
        tags: null,
        uploadedBy: testUserId,
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await mediaService.deleteMedia(mediaId);

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(200);

      const check = await mediaService.getMediaById(mediaId);
      expect(check.success).toBe(false);
    });
  });

  describe("the size cap the installation configured", () => {
    /*
     * This writer sits UNDER the validator on every path — the unified service
     * wraps it, and the published server action calls it directly — so a cap of
     * its own refuses, from the inside, a file the configured policy has already
     * allowed, and names a limit the install never set.
     *
     * Real bytes throughout. The gate measures the buffer rather than the `size`
     * beside it, so a small buffer declaring a large size no longer reaches it.
     */
    const ONE_MB = 1024 * 1024;

    /** The writer as its constructors build it, carrying a configured cap. */
    function writerWithCap(maxUploadBytes: number | undefined): MediaService {
      return new MediaService(
        testDb.adapter,
        testLogger,
        undefined,
        undefined,
        maxUploadBytes
      );
    }

    async function upload(service: MediaService, bytes: number) {
      return service.uploadMedia({
        file: Buffer.alloc(bytes, 0x61),
        filename: "payload.bin",
        mimeType: "application/octet-stream",
        size: bytes,
        uploadedBy: testUserId,
      });
    }

    it("refuses past the INSTALL's limit, naming that limit", async () => {
      const result = await upload(writerWithCap(ONE_MB), 2 * ONE_MB);

      expect(result.statusCode).toBe(400);
      // The install's number, not this module's built-in 10MB.
      expect(result.message).toContain("1MB");
    });

    it("accepts what that same cap allows", async () => {
      /*
       * Without this, the case above is equally satisfied by a writer that
       * refuses every upload.
       */
      const result = await upload(writerWithCap(ONE_MB), 1024);

      expect(result.success).toBe(true);
    });

    it("accepts the REFUSED file when no cap was configured", async () => {
      /*
       * The control that makes the refusal above attributable. The same bytes
       * are under the built-in 10MB default, so a service refusing them for any
       * reason other than the injected cap would refuse them here too — and the
       * first case would prove nothing about which number decided.
       */
      const result = await upload(writerWithCap(undefined), 2 * ONE_MB);

      expect(result.success).toBe(true);
    });
  });

  describe("getStorageType", () => {
    it("should return current storage adapter type", () => {
      const storageType = mediaService.getStorageType();

      expect(storageType).toBe("local");
    });
  });
});

describe("storeAdminThumbnails, as a later fill stores the squares an item lacks", () => {
  it("asks the storage to keep each one as immutable", async () => {
    const upload = vi.fn(async (_buffer: Buffer, options: UploadOptions) => ({
      url: `https://test.com/${options.filename}`,
      path: options.filename,
    }));
    const square = (side: number) => ({
      buffer: Buffer.from(`thumbnail-${side}`),
      metadata: { width: side, height: side, format: "webp", size: 12 },
    });
    await storeAdminThumbnails(
      { storage: { upload }, logger: testLogger },
      { adminThumbnails: { 96: square(96), 320: square(320) } },
      "photo.jpg",
      "item-1",
      { boxes: [96] }
    );

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][1]).toMatchObject({
      filename: "thumb_96_photo.webp",
      immutable: true,
    });
  });
});
