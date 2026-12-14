import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveAllowedHosts } from "../allowed-hosts";

/**
 * The list both checks are answered against.
 *
 * Everything here is about a widening that would not be noticed. An entry that
 * silently fails to parse, a fallback that quietly adds a name the operator did
 * not write, a port left on an entry so it matches nothing: each leaves an
 * endpoint that looks configured and is not.
 */
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the hostnames the endpoint answers on", () => {
  it("takes the hostname out of whatever form an address arrives in", () => {
    // All four are the same install. The checks compare hostnames and ignore
    // ports, so an entry that kept its port would match nothing at all — and
    // would look like a configured allowlist while refusing every request.
    expect(
      resolveAllowedHosts([
        "https://cms.example.com",
        "cms.example.com:3000",
        "http://cms.example.com/admin/api/mcp",
        "cms.example.com",
      ])
    ).toEqual(["cms.example.com"]);
  });

  it("reads a bare host:port, which parses as a scheme if left alone", () => {
    // `new URL("cms.example.com:3000")` succeeds: it reads `cms.example.com:`
    // as the SCHEME and leaves the hostname empty. Parsing first and checking
    // afterwards therefore drops the entry rather than failing on it.
    expect(resolveAllowedHosts(["cms.example.com:3000"])).toEqual([
      "cms.example.com",
    ]);
  });

  it("keeps the brackets an IPv6 literal needs", () => {
    expect(resolveAllowedHosts(["[::1]:3000"])).toEqual(["[::1]"]);
  });

  it("refuses everything when the list an operator wrote resolves to nothing", () => {
    // Falling back here would turn a typo into a wider endpoint, and silently:
    // the install would answer on localhost while its configuration said
    // something else entirely. An empty list refuses on the first call instead.
    expect(resolveAllowedHosts(["not a host"])).toEqual([]);
    expect(resolveAllowedHosts([])).toEqual([]);
  });

  it("does not add localhost to a list an operator wrote", () => {
    // The control on the fallback below. Naming your own hostnames is a
    // statement about which names are legitimate, and a default that survived
    // it would not be the list you wrote.
    expect(resolveAllowedHosts(["cms.example.com"])).toEqual([
      "cms.example.com",
    ]);
  });

  it("falls back to the address the install states about itself", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://cms.example.com");

    expect(resolveAllowedHosts()).toEqual(["cms.example.com"]);
  });

  it("answers on localhost when the install has stated no address", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");

    // A development install works, and a deployed one that has said nothing
    // about its own address refuses rather than guessing.
    expect(resolveAllowedHosts()).toEqual(["localhost", "127.0.0.1", "[::1]"]);
  });

  it("falls back rather than trusting an unparseable published address", () => {
    // The control on the case above. A malformed value must not resolve to an
    // empty hostname that then matches nothing, nor to the raw string.
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "not a url");

    expect(resolveAllowedHosts()).toEqual(["localhost", "127.0.0.1", "[::1]"]);
  });
});

/**
 * A site with no fixed app address still says which addresses are its own: the
 * origins it lists in `NEXTLY_ALLOWED_ORIGINS`, and on Vercel the deployment's
 * own addresses. Those are the names the endpoint answers on then, before it
 * falls back to localhost, and never every host.
 */
describe("the hostnames with no fixed app address", () => {
  function nothingFixed(): void {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("NEXTLY_ALLOWED_ORIGINS", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");
    vi.stubEnv("VERCEL_URL", "");
    vi.stubEnv("VERCEL_BRANCH_URL", "");
  }

  it("answers on the hostnames the site lists as its own origins", () => {
    nothingFixed();
    vi.stubEnv(
      "NEXTLY_ALLOWED_ORIGINS",
      "https://cms.example.com, http://localhost:3005"
    );

    expect(resolveAllowedHosts()).toEqual(["cms.example.com", "localhost"]);
  });

  it("answers on Vercel's own addresses for the deployment", () => {
    nothingFixed();
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "my-site.com");
    vi.stubEnv("VERCEL_URL", "my-site-abc123.vercel.app");
    vi.stubEnv("VERCEL_BRANCH_URL", "my-site-git-main.vercel.app");

    expect(resolveAllowedHosts()).toEqual([
      "my-site.com",
      "my-site-abc123.vercel.app",
      "my-site-git-main.vercel.app",
    ]);
  });

  it("joins the listed origins and Vercel's addresses into one list", () => {
    nothingFixed();
    vi.stubEnv("NEXTLY_ALLOWED_ORIGINS", "https://cms.example.com");
    vi.stubEnv("VERCEL_URL", "my-site-abc123.vercel.app");

    expect(resolveAllowedHosts()).toEqual([
      "cms.example.com",
      "my-site-abc123.vercel.app",
    ]);
  });

  it("still prefers the fixed app address when one is set", () => {
    nothingFixed();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
    vi.stubEnv("NEXTLY_ALLOWED_ORIGINS", "https://cms.example.com");

    expect(resolveAllowedHosts()).toEqual(["app.example.com"]);
  });

  it("never answers on every host, whatever it is given", () => {
    // A wildcard or a blank entry in a list must widen nothing: the endpoint
    // checks Host against these names, and "*" would be taken literally by
    // nothing and generously by nobody, so it is dropped rather than kept.
    nothingFixed();
    vi.stubEnv("NEXTLY_ALLOWED_ORIGINS", "*, ,https://*");
    vi.stubEnv("VERCEL_URL", "*");

    const hosts = resolveAllowedHosts();
    expect(hosts).toEqual(["localhost", "127.0.0.1", "[::1]"]);
    expect(hosts.some(host => host.includes("*"))).toBe(false);
  });
});
