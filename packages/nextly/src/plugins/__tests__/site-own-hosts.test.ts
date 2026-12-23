/**
 * The site's own hosts, as `ctx.site.ownHosts` lends them: every source read,
 * each host spelled one way, and a storage adapter's CDN or bucket host
 * included, since that is the host a plugin cannot find for itself.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { _resetEnvCache } from "../../shared/lib/env";
import {
  ownHostsOf,
  siteOwnHosts,
  type PublicAddressHolder,
} from "../site-own-hosts";

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
});

/** A storage plugin whose adapter forms addresses under `base`. */
function servedFrom(base: string): PublicAddressHolder {
  return { adapter: { getPublicUrl: path => `${base}/${path}` } };
}

/** A storage plugin whose adapter forms no public address at all. */
function servedNowhere(): PublicAddressHolder {
  return {
    adapter: {
      getPublicUrl: () => {
        throw new Error("this store keeps its files private");
      },
    },
  };
}

describe("ownHostsOf", () => {
  it("includes the custom CDN domain a storage adapter serves media from", () => {
    // The case the list exists for: an S3 bucket behind `cdn.example-media.com`
    // is where an uploaded file is served, and only the adapter knows it.
    expect(
      ownHostsOf({
        addresses: ["https://www.site.test"],
        hostnames: [],
        storage: [servedFrom("https://cdn.example-media.com")],
      })
    ).toEqual(["www.site.test", "cdn.example-media.com"]);
  });

  it("includes a bucket's own host where no CDN is in front of it", () => {
    expect(
      ownHostsOf({
        addresses: [],
        hostnames: [],
        storage: [servedFrom("https://site-media.s3.eu-west-1.amazonaws.com")],
      })
    ).toEqual(["site-media.s3.eu-west-1.amazonaws.com"]);
  });

  it("includes the host an adapter names itself, when its paths are already full URLs", () => {
    // A Vercel Blob store: `getPublicUrl("")` is "", and the store's host
    // comes from the adapter's own answer instead.
    const blob: PublicAddressHolder = {
      adapter: {
        getPublicUrl: path => path,
        publicHost: () => "StoreAbc.public.blob.vercel-storage.com",
      },
    };
    const privateBlob: PublicAddressHolder = {
      adapter: { getPublicUrl: path => path, publicHost: () => undefined },
    };
    expect(
      ownHostsOf({ addresses: [], hostnames: [], storage: [blob, privateBlob] })
    ).toEqual(["storeabc.public.blob.vercel-storage.com"]);
  });

  it("leaves out an adapter that forms no address, and one served from a path on the site", () => {
    expect(
      ownHostsOf({
        addresses: [],
        hostnames: [],
        storage: [servedNowhere(), servedFrom("/uploads")],
      })
    ).toEqual([]);
  });

  it("spells each host one way: lower case, no port, no trailing dot, once", () => {
    expect(
      ownHostsOf({
        addresses: [
          "https://WWW.Site.Test:8443/admin",
          "https://www.site.test.",
          null,
          "not an address",
          "*",
        ],
        hostnames: ["Preview-ABC.vercel.app", "www.site.test"],
        storage: [servedFrom("https://CDN.site.test:443")],
      })
    ).toEqual(["www.site.test", "preview-abc.vercel.app", "cdn.site.test"]);
  });

  it("is frozen", () => {
    expect(
      Object.isFrozen(ownHostsOf({ addresses: [], hostnames: [], storage: [] }))
    ).toBe(true);
  });
});

describe("siteOwnHosts", () => {
  it("reads the site's origin, its listed origins, its production addresses and Vercel's addresses", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://www.site.test");
    vi.stubEnv(
      "NEXTLY_ALLOWED_ORIGINS",
      "https://admin.site.test,https://www.site.test"
    );
    vi.stubEnv(
      "NEXTLY_PRODUCTION_ADDRESSES",
      "https://site.example,https://site.example.de"
    );
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "site.vercel.app");
    vi.stubEnv("VERCEL_URL", "site-abc123.vercel.app");
    vi.stubEnv("VERCEL_BRANCH_URL", "");
    _resetEnvCache();

    expect(siteOwnHosts([servedFrom("https://media.site-cdn.net")])).toEqual([
      "www.site.test",
      "admin.site.test",
      "site.example",
      "site.example.de",
      "site.vercel.app",
      "site-abc123.vercel.app",
      "media.site-cdn.net",
    ]);
  });
});
