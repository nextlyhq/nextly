/**
 * Direct API - Media Namespace Tests
 *
 * Tests: media.upload, media.find, media.findByID, media.update,
 *        media.delete, media.bulkDelete, media.folders.list, media.folders.create
 */

import { describe, it, expect, beforeEach, afterAll } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import type { Nextly } from "../nextly";

import { setupTestNextly, type TestMocks } from "./helpers/test-setup";

describe("Direct API - Media Operations", () => {
  let nextly: Nextly;
  let mocks: TestMocks;
  let cleanup: () => void;

  beforeEach(() => {
    const setup = setupTestNextly();
    nextly = setup.nextly;
    mocks = setup.mocks;
    cleanup = setup.cleanup;
  });

  afterAll(() => {
    cleanup?.();
  });

  describe("media.upload()", () => {
    it("should return uploaded file", async () => {
      const mockFile = {
        id: "media-1",
        filename: "image.jpg",
        originalFilename: "image.jpg",
        mimeType: "image/jpeg",
        size: 1024,
        url: "/media/image.jpg",
        uploadedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mocks.mediaService.upload.mockResolvedValue(mockFile);

      const result = await nextly.media.upload({
        file: {
          data: Buffer.from("test"),
          name: "image.jpg",
          mimetype: "image/jpeg",
          size: 1024,
        },
        altText: "Test image",
      });

      expect(result).toEqual(mockFile);
      expect(mocks.mediaService.upload).toHaveBeenCalledWith(
        expect.objectContaining({
          buffer: expect.any(Buffer),
          filename: "image.jpg",
          mimeType: "image/jpeg",
          size: 1024,
          altText: "Test image",
        }),
        expect.any(Object), // RequestContext
        // The actor: none, since this instance names nobody.
        undefined
      );
    });

    it("should pass folder parameter", async () => {
      mocks.mediaService.upload.mockResolvedValue({ id: "m1" });

      await nextly.media.upload({
        file: {
          data: Buffer.from("test"),
          name: "doc.pdf",
          mimetype: "application/pdf",
          size: 2048,
        },
        folder: "folder-123",
      });

      expect(mocks.mediaService.upload).toHaveBeenCalledWith(
        expect.objectContaining({
          folderId: "folder-123",
        }),
        expect.any(Object),
        // The actor: none, since this instance names nobody.
        undefined
      );
    });

    it("should throw on upload failure", async () => {
      // Services throw NextlyError directly (post-PR-4); the namespace
      // passes it through unchanged after `convertServiceError` was deleted.
      mocks.mediaService.upload.mockRejectedValue(
        new NextlyError({
          code: "VALIDATION_ERROR",
          publicMessage: "File too large",
          statusCode: 400,
        })
      );

      await expect(
        nextly.media.upload({
          file: {
            data: Buffer.from("test"),
            name: "big.zip",
            mimetype: "application/zip",
            size: 999999999,
          },
        })
      ).rejects.toThrow(NextlyError);
    });
  });

  describe("media.find()", () => {
    it("should return paginated media files", async () => {
      const mockFiles = [
        { id: "m1", filename: "a.jpg", url: "/a.jpg" },
        { id: "m2", filename: "b.jpg", url: "/b.jpg" },
      ];
      mocks.mediaService.listMedia.mockResolvedValue({
        data: mockFiles,
        pagination: { total: 2, limit: 24, offset: 0, hasMore: false },
      });

      const result = await nextly.media.find();

      expect(result.items).toEqual(mockFiles);
      expect(result.meta.total).toBe(2);
      expect(result.meta.limit).toBe(24); // default limit
    });

    it("should pass search, mimeType, folder, pagination, sorting", async () => {
      mocks.mediaService.listMedia.mockResolvedValue({
        data: [],
        pagination: { total: 0, limit: 10, offset: 0, hasMore: false },
      });

      await nextly.media.find({
        search: "photo",
        mimeType: "image",
        folder: "folder-1",
        limit: 10,
        page: 2,
        sortBy: "uploadedAt",
        sortOrder: "desc",
      });

      expect(mocks.mediaService.listMedia).toHaveBeenCalledWith(
        expect.objectContaining({
          search: "photo",
          type: "image",
          folderId: "folder-1",
          limit: 10,
          page: 2,
          sortBy: "uploadedAt",
          sortOrder: "desc",
        }),
        expect.any(Object)
      );
    });

    it("should calculate pagination fields", async () => {
      mocks.mediaService.listMedia.mockResolvedValue({
        data: [],
        pagination: { total: 100, limit: 24, offset: 0, hasMore: true },
      });

      const result = await nextly.media.find({ limit: 24, page: 1 });

      expect(result.meta.totalPages).toBe(5); // ceil(100/24) = 5
      expect(result.meta.hasNext).toBe(true);
      expect(result.meta.hasPrev).toBe(false);
    });
  });

  describe("media.findByID()", () => {
    it("should return media file", async () => {
      const mockFile = {
        id: "media-1",
        filename: "photo.jpg",
        url: "/photo.jpg",
      };
      mocks.mediaService.findById.mockResolvedValue(mockFile);

      const result = await nextly.media.findByID({ id: "media-1" });

      expect(result).toEqual(mockFile);
    });

    it("should return null with disableErrors when not found", async () => {
      mocks.mediaService.findById.mockRejectedValue(
        NextlyError.notFound({ logContext: { entity: "media" } })
      );

      const result = await nextly.media.findByID({
        id: "missing",
        disableErrors: true,
      });

      expect(result).toBeNull();
    });

    it("should throw on not found without disableErrors", async () => {
      mocks.mediaService.findById.mockRejectedValue(
        NextlyError.notFound({ logContext: { entity: "media" } })
      );

      await expect(
        nextly.media.findByID({ id: "missing" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("media.update()", () => {
    it("should return updated media file", async () => {
      const mockFile = { id: "m1", filename: "photo.jpg", altText: "Updated" };
      mocks.mediaService.update.mockResolvedValue(mockFile);

      const result = await nextly.media.update({
        id: "m1",
        data: { altText: "Updated", caption: "A photo" },
      });

      expect(result.item).toEqual(mockFile);
      expect(result.message).toBe("Media updated.");
      expect(mocks.mediaService.update).toHaveBeenCalledWith(
        "m1",
        expect.objectContaining({
          altText: "Updated",
          caption: "A photo",
        }),
        expect.any(Object),
        // The actor: none, since this instance names nobody.
        undefined
      );
    });

    it("should throw when id is missing", async () => {
      await expect(
        nextly.media.update({ id: "", data: { altText: "x" } })
      ).rejects.toThrow("'id' is required");
    });

    it("should pass all data fields", async () => {
      mocks.mediaService.update.mockResolvedValue({ id: "m1" });

      await nextly.media.update({
        id: "m1",
        data: {
          filename: "renamed.jpg",
          altText: "Alt",
          caption: "Caption",
          tags: ["a", "b"],
          folderId: "folder-1",
        },
      });

      expect(mocks.mediaService.update).toHaveBeenCalledWith(
        "m1",
        {
          filename: "renamed.jpg",
          altText: "Alt",
          caption: "Caption",
          tags: ["a", "b"],
          folderId: "folder-1",
        },
        expect.any(Object),
        // The actor: none, since this instance names nobody.
        undefined
      );
    });
  });

  describe("media.delete()", () => {
    it("should return MutationResult", async () => {
      mocks.mediaService.delete.mockResolvedValue(undefined);

      const result = await nextly.media.delete({ id: "m1" });

      expect(result).toEqual({
        message: "Media deleted.",
        item: { id: "m1" },
      });
    });

    it("should throw when id is missing", async () => {
      await expect(nextly.media.delete({ id: "" })).rejects.toThrow(
        "'id' is required"
      );
    });

    it("should throw on not found", async () => {
      // Services throw NextlyError directly (post-PR-4); the namespace
      // passes it through unchanged after `convertServiceError` was deleted.
      mocks.mediaService.delete.mockRejectedValue(
        NextlyError.notFound({ logContext: { entity: "media" } })
      );

      await expect(
        nextly.media.delete({ id: "missing" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("media.bulkDelete()", () => {
    it("should return bulk operation result", async () => {
      // The service already returns the canonical BulkOperationResult, and the
      // namespace passes it through untranslated -- so the double has to BE
      // that shape. A per-item failure is structured `{id, code, message}`, not
      // a free-text `error`: the code is what a caller branches on, and the
      // message is the public-safe one that never echoes an identifier.
      const serviceResult = {
        successes: [{ id: "m1" }, { id: "m2" }],
        failures: [{ id: "m3", code: "NOT_FOUND", message: "Not found." }],
        total: 3,
        successCount: 2,
        failedCount: 1,
      };
      mocks.mediaService.bulkDelete.mockResolvedValue(serviceResult);

      const result = await nextly.media.bulkDelete({
        ids: ["m1", "m2", "m3"],
      });

      expect(result.successCount).toBe(2);
      expect(result.failedCount).toBe(1);
      expect(result.successes).toEqual([{ id: "m1" }, { id: "m2" }]);
      expect(result.failures).toEqual([
        { id: "m3", code: "NOT_FOUND", message: "Not found." },
      ]);
      // The pass-through is the contract here: the boundary no longer
      // translates, so anything it added or dropped would be a regression.
      expect(result).toEqual(serviceResult);
    });

    it("should return empty result for empty ids", async () => {
      const result = await nextly.media.bulkDelete({ ids: [] });

      // Short-circuited before the service, so this is the namespace's own
      // empty BulkOperationResult -- asserted whole, because a partial one
      // would still satisfy a successCount check.
      expect(result).toEqual({
        successes: [],
        failures: [],
        total: 0,
        successCount: 0,
        failedCount: 0,
      });
      expect(mocks.mediaService.bulkDelete).not.toHaveBeenCalled();
    });
  });

  describe("media.folders.list()", () => {
    it("should return root folders when no parent", async () => {
      const mockFolders = [
        { id: "f1", name: "Photos" },
        { id: "f2", name: "Documents" },
      ];
      mocks.mediaService.listRootFolders.mockResolvedValue(mockFolders);

      const result = await nextly.media.folders.list();

      expect(result).toEqual(mockFolders);
      expect(mocks.mediaService.listRootFolders).toHaveBeenCalled();
    });

    it("should return subfolders when parent specified", async () => {
      const mockFolders = [{ id: "sub1", name: "Vacation" }];
      mocks.mediaService.listSubfolders.mockResolvedValue(mockFolders);

      const result = await nextly.media.folders.list({ parent: "f1" });

      expect(result).toEqual(mockFolders);
      expect(mocks.mediaService.listSubfolders).toHaveBeenCalledWith(
        "f1",
        expect.any(Object)
      );
    });

    it("finds folders by their IDs, or by an ID or a name, and never under a parent as well", async () => {
      const found = [{ id: "f1", name: "Photos" }];
      mocks.mediaService.findFolders.mockResolvedValue(found);

      for (const search of [{ ids: ["f1", "f2"] }, { idOrName: "Photos" }]) {
        expect(await nextly.media.folders.list(search)).toEqual(found);
        expect(mocks.mediaService.findFolders).toHaveBeenLastCalledWith(
          { ids: undefined, idOrName: undefined, ...search },
          expect.any(Object)
        );
      }
      await expect(
        nextly.media.folders.list({ parent: "f1", idOrName: "Photos" })
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(mocks.mediaService.findFolders).toHaveBeenCalledTimes(2);
      expect(mocks.mediaService.listSubfolders).not.toHaveBeenCalled();
    });
  });

  describe("media.folders.create()", () => {
    it("should return created folder", async () => {
      const mockFolder = {
        id: "f1",
        name: "Photos",
        createdAt: new Date().toISOString(),
      };
      mocks.mediaService.createFolder.mockResolvedValue(mockFolder);

      const result = await nextly.media.folders.create({ name: "Photos" });

      expect(result).toEqual(mockFolder);
      expect(mocks.mediaService.createFolder).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Photos",
          parentId: null,
        }),
        expect.any(Object)
      );
    });

    it("should pass all folder options", async () => {
      mocks.mediaService.createFolder.mockResolvedValue({ id: "f1" });

      await nextly.media.folders.create({
        name: "Vacation",
        description: "Holiday photos",
        color: "#ff0000",
        icon: "camera",
        parent: "parent-folder",
      });

      expect(mocks.mediaService.createFolder).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Vacation",
          description: "Holiday photos",
          color: "#ff0000",
          icon: "camera",
          parentId: "parent-folder",
        }),
        expect.any(Object)
      );
    });

    it("should throw when name is missing", async () => {
      await expect(nextly.media.folders.create({ name: "" })).rejects.toThrow(
        "'name' is required"
      );
    });
  });
});
