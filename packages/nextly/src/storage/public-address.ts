/**
 * The address a storage adapter serves its files under, and the host in it.
 *
 * One reading for every question asked of it: where the site keeps its media
 * (`MediaStorage.locationDescription`) and which hosts are the site's own
 * (`plugins/site-own-hosts`). A cloud adapter's address names its bucket, or
 * the CDN or custom domain in front of it; the local adapter's is a path on
 * the site itself.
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
