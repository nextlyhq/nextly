/**
 * The address a storage adapter serves its files under, and the host in it.
 *
 * One reading for every question asked of it: where the site keeps its media
 * (`MediaStorage.locationDescription`) and which hosts are the site's own
 * (`plugins/site-own-hosts`). A cloud adapter's address names its bucket, or
 * the CDN or custom domain in front of it; the local adapter's is a path on
 * the site itself. An adapter whose stored paths are already full URLs (a
 * Vercel Blob store) forms no address from an empty path, and names its host
 * itself (`publicHost`).
 *
 * @module storage/public-address
 */
import type { IStorageAdapter } from "./types";

/**
 * The address `adapter` forms for a file at its root (`getPublicUrl("")`), or
 * null when it forms none: a store of private files refuses to, and a
 * Cloudflare R2 bucket with no `publicUrl` has none to form.
 */
export function adapterPublicAddress(
  adapter: Pick<IStorageAdapter, "getPublicUrl">
): string | null {
  try {
    return adapter.getPublicUrl("");
  } catch {
    return null;
  }
}

/**
 * The lower-case hostname `adapter` serves its public files from, or null
 * when it serves none: its own answer where it gives one (`publicHost`),
 * else the host of the address it forms for its root. An adapter that
 * cannot answer is read as serving none, as one that forms no address is.
 */
export function adapterPublicHost(
  adapter: Pick<IStorageAdapter, "getPublicUrl" | "publicHost">
): string | null {
  if (typeof adapter.publicHost === "function") {
    let named: string | undefined;
    try {
      named = adapter.publicHost();
    } catch {
      return null;
    }
    return named === undefined ? null : publicAddressHost(`https://${named}`);
  }
  const address = adapterPublicAddress(adapter);
  return address === null ? null : publicAddressHost(address);
}

/**
 * The lower-case hostname an absolute http(s) address is served from, without
 * a trailing dot, or null for anything else: a path such as `/uploads/` is
 * served from the site's own origin, and names no other host.
 */
export function publicAddressHost(address: string): string | null {
  if (!/^https?:\/\//i.test(address)) return null;
  try {
    const host = new URL(address).hostname.toLowerCase().replace(/\.$/, "");
    return host === "" ? null : host;
  } catch {
    return null;
  }
}
