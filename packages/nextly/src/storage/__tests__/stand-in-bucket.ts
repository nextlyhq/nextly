/**
 * A storage that keeps files in memory, keyed and addressed exactly as the
 * S3 or Vercel Blob adapter keys and addresses them, or as a custom adapter
 * that chooses every key itself may: on S3 `YYYY/MM/<uuid>-<name>`, on Vercel
 * Blob a URL with a random suffix, which is also the blob's path, and on
 * `own-keys` a random key with no name in it, served at `.../f/<key>`. For
 * tests of what core stores and removes through each adapter's contract,
 * where the adapter packages themselves are not dependencies of this one.
 */
import { randomUUID } from "node:crypto";

import type { IStorageAdapter, StorageType, UploadOptions } from "../types";

/** The stand-in storage, by the adapter it keys and addresses files as. */
export class Bucket implements IStorageAdapter {
  readonly files = new Map<string, Buffer>();
  /**
   * Writing at a key of core's choosing, as the S3 and Vercel Blob adapters
   * can; `own-keys` chooses every key itself, so it has none, the optional
   * method left out as such an adapter leaves it out.
   */
  readonly uploadAt?: IStorageAdapter["uploadAt"];
  constructor(private readonly scheme: "s3" | "vercel-blob" | "own-keys") {
    if (scheme !== "own-keys") {
      this.uploadAt = async (filePath, buffer) => {
        this.files.set(filePath, buffer);
        return { url: this.getPublicUrl(filePath), path: filePath };
      };
    }
  }
  async read(filePath: string) {
    return this.files.get(filePath) ?? null;
  }

  async upload(buffer: Buffer, options: UploadOptions) {
    if (this.scheme === "s3") {
      const key = `2026/10/${randomUUID()}-${options.filename}`;
      this.files.set(key, buffer);
      return { url: this.getPublicUrl(key), path: key };
    }
    if (this.scheme === "own-keys") {
      const key = randomUUID().replace(/-/g, "");
      this.files.set(key, buffer);
      return { url: this.getPublicUrl(key), path: key };
    }
    const dot = options.filename.lastIndexOf(".");
    const suffix = randomUUID().slice(0, 8);
    const url = `https://abc123.public.blob.vercel-storage.com/${options.filename.slice(0, dot)}-${suffix}${options.filename.slice(dot)}`;
    this.files.set(url, buffer);
    return { url, path: url };
  }
  async delete(filePath: string) {
    this.files.delete(filePath);
  }
  async exists(filePath: string) {
    return this.files.has(filePath);
  }
  getPublicUrl(filePath: string) {
    if (this.scheme === "s3") {
      return `https://bucket.s3.eu-west-1.amazonaws.com/${filePath}`;
    }
    if (this.scheme === "own-keys") {
      return `https://files.example.com/f/${filePath}`;
    }
    return filePath;
  }
  getType() {
    return this.scheme;
  }
  /**
   * The `type` a storage plugin holding this stand-in declares. `StorageType`
   * names only the shipped adapters, so the custom `own-keys` storage borrows
   * S3's label; what core does with a file is decided by the adapter itself
   * (`getType`, `uploadAt`), never by the label.
   */
  get pluginType(): StorageType {
    return this.scheme === "own-keys" ? "s3" : this.scheme;
  }
}
