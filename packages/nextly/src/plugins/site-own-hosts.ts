/**
 * The hostnames this site is served from, which a plugin reads as
 * `ctx.site.ownHosts`.
 *
 * A plugin that accepts an address from outside sometimes has to refuse one
 * that is the site's own: an address on the site's domain, or on the CDN its
 * media is served from, is somewhere anyone who can upload a file can put
 * content the site appears to publish. The plugin cannot know every one of
 * those hosts, and the media host in particular lives in the storage
 * adapter's configuration, which no plugin reads. So core lends the list.
 *
 * Every source is a statement the site already makes about itself:
 *
 * - its origin while a request is handled (`currentSiteOrigin`:
 *   `NEXT_PUBLIC_APP_URL`, else the request's known address, else Vercel's
 *   production address);
 * - the origins in `NEXTLY_ALLOWED_ORIGINS` and `NEXTLY_PRODUCTION_ADDRESSES`;
 * - Vercel's own addresses for the deployment;
 * - each storage adapter's public host: the host of its public address
 *   (`getPublicUrl("")`), its bucket's or the CDN or custom domain in front
 *   of it, or the host it names itself (`publicHost`) where its stored paths
 *   are already full URLs, as a Vercel Blob store's are. Media on the site's
 *   own disk is served under its origin, which is already in the list.
 *
 * Read at each ask, from the process and the configured storage, like
 * `ctx.site.productionAddresses`: no database, and safe anywhere.
 *
 * @module plugins/site-own-hosts
 */
import { vercelDeploymentHosts } from "../auth/csrf/known-address";
import { deployProductionAddresses } from "../domains/environments/production-addresses";
import { env } from "../shared/lib/env";
import { currentSiteOrigin } from "../shared/lib/get-base-url";
import {
  adapterPublicHost,
  publicAddressHost,
} from "../storage/public-address";
import type { IStorageAdapter } from "../storage/types";

/** A storage plugin, as far as its public address goes. */
export interface PublicAddressHolder {
  readonly adapter: Pick<IStorageAdapter, "getPublicUrl" | "publicHost">;
}

/** Where {@link ownHostsOf} reads the site's hosts from. */
export interface SiteHostSources {
  /** Origins or addresses the site is served at; null for an unknown one. */
  readonly addresses: readonly (string | null)[];
  /** Bare hostnames the site is served at, without a scheme. */
  readonly hostnames: readonly string[];
  /** The configured storage plugins. */
  readonly storage: readonly PublicAddressHolder[];
}

/**
 * The hostnames `sources` name, lower-case, without a port or a trailing
 * dot, each once, in the order first named. Frozen. An address that is not
 * an absolute http(s) URL names no host and is left out.
 */
export function ownHostsOf(sources: SiteHostSources): readonly string[] {
  const hosts = new Set<string>();
  const add = (address: string | null): void => {
    const host = address === null ? null : publicAddressHost(address);
    if (host !== null) hosts.add(host);
  };
  for (const address of sources.addresses) add(address);
  for (const hostname of sources.hostnames) add(`https://${hostname}`);
  for (const plugin of sources.storage) {
    const host = adapterPublicHost(plugin.adapter);
    if (host !== null) hosts.add(host);
  }
  return Object.freeze([...hosts]);
}

/** The hostnames this site is served from, as the module comment lists them. */
export function siteOwnHosts(
  storage: readonly PublicAddressHolder[]
): readonly string[] {
  return ownHostsOf({
    addresses: [
      currentSiteOrigin(),
      ...(env.NEXTLY_ALLOWED_ORIGINS_PARSED ?? []),
      ...deployProductionAddresses(),
    ],
    hostnames: vercelDeploymentHosts(),
    storage,
  });
}
