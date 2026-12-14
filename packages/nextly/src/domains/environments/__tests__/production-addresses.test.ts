/**
 * The site's production addresses, as core reads them from the deploy and
 * hands them to plugins (`ctx.site.productionAddresses`):
 *
 * - each entry of `NEXTLY_PRODUCTION_ADDRESSES` read as an http(s) origin, in
 *   order, each once, a path or a trailing slash cut to the origin;
 * - an entry that is not an http(s) address left out, the rest kept;
 * - none where the variable is unset or empty;
 * - and the answer frozen, so one reader can't change what another reads.
 *
 * That a started site's plugins read these through their context is the SEO
 * plugin's `staging/__tests__/guard.integration.test.ts`, on a real start.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  deployProductionAddresses,
  PRODUCTION_ADDRESSES_VARIABLE,
  productionAddressesIn,
} from "../production-addresses";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the production addresses a deploy names", () => {
  it("are the origins of the list, in order, each once", () => {
    expect(
      productionAddressesIn(
        " https://acme.example/ , https://acme.de/shop?x=1,https://ACME.example,http://localhost:3000"
      )
    ).toEqual([
      "https://acme.example",
      "https://acme.de",
      "http://localhost:3000",
    ]);
  });

  it("leave out an entry that is not an http(s) address", () => {
    expect(
      productionAddressesIn("nope, ftp://files.example, ,https://acme.example")
    ).toEqual(["https://acme.example"]);
  });

  it("are none where the list names none", () => {
    expect(productionAddressesIn(undefined)).toEqual([]);
    expect(productionAddressesIn("")).toEqual([]);
  });

  it("are read from NEXTLY_PRODUCTION_ADDRESSES, frozen", () => {
    expect(PRODUCTION_ADDRESSES_VARIABLE).toBe("NEXTLY_PRODUCTION_ADDRESSES");
    vi.stubEnv(
      "NEXTLY_PRODUCTION_ADDRESSES",
      "https://acme.example,https://acme.de"
    );
    const addresses = deployProductionAddresses();
    expect(addresses).toEqual(["https://acme.example", "https://acme.de"]);
    expect(Object.isFrozen(addresses)).toBe(true);

    vi.stubEnv("NEXTLY_PRODUCTION_ADDRESSES", undefined);
    expect(deployProductionAddresses()).toEqual([]);
  });
});
