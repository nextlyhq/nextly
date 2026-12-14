// Why: getBaseUrl resolves the public origin used in email links and in
// absolutized media URLs. A regression in the priority chain (override >
// NEXT_PUBLIC_APP_URL > the request's known address > Vercel's production
// address for work with no request) or the trailing-slash strip silently
// breaks outbound links, and a guessed host sends a reset token to whoever
// answers on it. These tests lock the rules.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AddressSources } from "../../../auth/csrf/known-address";
import { NextlyError } from "../../../errors/nextly-error";
import { runWithRequestScope } from "../../../hooks/request-scope";

const mockEnv: {
  NEXT_PUBLIC_APP_URL?: string;
  NEXTLY_ALLOWED_ORIGINS_PARSED?: string[];
} = {
  NEXT_PUBLIC_APP_URL: undefined,
};
vi.mock("../env", () => ({
  get env() {
    return mockEnv;
  },
}));

import {
  currentSiteOrigin,
  getBaseUrl,
  getPublicOrigin,
  resolveOutboundOrigin,
} from "../get-base-url";

beforeEach(() => {
  mockEnv.NEXT_PUBLIC_APP_URL = undefined;
  mockEnv.NEXTLY_ALLOWED_ORIGINS_PARSED = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The sources an install with nothing set has, in the mode asked. */
function sources(overrides: Partial<AddressSources> = {}): AddressSources {
  return {
    trustProxy: false,
    allowedOrigins: [],
    vercelHosts: [],
    development: false,
    ...overrides,
  };
}

/** A request sent to `host`, as a browser or a forger would send it. */
function sentTo(host: string): Request {
  return new Request("http://internal:3000/admin/api/auth/forgot-password", {
    method: "POST",
    headers: { host },
  });
}

/** The message a refusal carries, which names the setting to add. */
function refusalOf(work: () => unknown): NextlyError {
  try {
    work();
  } catch (error) {
    if (NextlyError.is(error)) return error;
    throw error;
  }
  throw new Error("expected a refusal, and an address was answered");
}

describe("with no fixed address, the request's own", () => {
  it("is used when known, with its scheme, host and port", () => {
    expect(
      resolveOutboundOrigin({
        request: sentTo("localhost:3005"),
        sources: sources({ development: true }),
      })
    ).toEqual({ origin: "http://localhost:3005" });
  });

  it("is used from the request the boundary pinned, when none is passed", () => {
    vi.stubEnv("NODE_ENV", "development");
    const base = runWithRequestScope(sentTo("127.0.0.1:3001"), () =>
      getBaseUrl()
    );
    expect(base).toBe("http://127.0.0.1:3001");
  });

  it("is not used when unknown, and the refusal names it as the example", () => {
    expect(
      resolveOutboundOrigin({
        request: sentTo("evil.com"),
        sources: sources({ development: true }),
      })
    ).toEqual({ origin: null, example: "http://evil.com" });
  });

  it("is refused through getBaseUrl, naming NEXT_PUBLIC_APP_URL and never the forged host as a link", () => {
    const refusal = refusalOf(() =>
      runWithRequestScope(sentTo("evil.com"), () => getBaseUrl())
    );
    expect(refusal.code).toBe("CONFIGURATION_ERROR");
    expect(refusal.publicMessage).toContain(
      "NEXT_PUBLIC_APP_URL=http://evil.com"
    );
  });

  it("is refused in production for this machine's address, naming it", () => {
    vi.stubEnv("NODE_ENV", "production");
    const refusal = refusalOf(() =>
      runWithRequestScope(sentTo("127.0.0.1:3000"), () => getBaseUrl())
    );
    expect(refusal.publicMessage).toContain(
      "NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000"
    );
  });

  it("does not answer for a request that names no address", () => {
    expect(getPublicOrigin()).toBeNull();
    expect(
      resolveOutboundOrigin({
        request: new Request("http://internal/x"),
        sources: sources({ development: true }),
      })
    ).toEqual({ origin: null, example: null });
  });

  it("is passed over for the fixed address when one is set", () => {
    mockEnv.NEXT_PUBLIC_APP_URL = "https://cms.example.com";
    expect(
      resolveOutboundOrigin({
        request: sentTo("evil.com"),
        sources: sources(),
      })
    ).toEqual({ origin: "https://cms.example.com" });
  });
});

/**
 * The site's own origin for a plugin judging what a request writes, such as
 * page code: the request's address only where it is known, so a forged Host,
 * or a forwarded one where the proxy is not trusted, never becomes the site's
 * own.
 */
describe("currentSiteOrigin", () => {
  it("is the request's known address, with its port", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(
      runWithRequestScope(sentTo("127.0.0.1:3001"), () => currentSiteOrigin())
    ).toBe("http://127.0.0.1:3001");
  });

  it("is none for a forged Host", () => {
    expect(
      runWithRequestScope(sentTo("evil.com"), () => currentSiteOrigin())
    ).toBeNull();
  });

  it("ignores a forwarded host where the proxy is not trusted", () => {
    vi.stubEnv("NODE_ENV", "development");
    const forwarded = new Request(
      "http://internal:3000/admin/api/collections",
      {
        method: "POST",
        headers: {
          host: "127.0.0.1:3001",
          "x-forwarded-host": "evil.com",
          "x-forwarded-proto": "https",
        },
      }
    );
    expect(runWithRequestScope(forwarded, () => currentSiteOrigin())).toBe(
      "http://127.0.0.1:3001"
    );
  });

  it("is the fixed address when one is set, whatever the request", () => {
    mockEnv.NEXT_PUBLIC_APP_URL = "https://cms.example.test/";
    expect(
      runWithRequestScope(sentTo("evil.com"), () => currentSiteOrigin())
    ).toBe("https://cms.example.test");
  });
});

describe("with no request at all, as in a job", () => {
  it("uses Vercel's production address over https", () => {
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "my-site.com");
    expect(resolveOutboundOrigin({ sources: sources() })).toEqual({
      origin: "https://my-site.com",
    });
  });

  it("refuses rather than guess, naming the setting with a placeholder", () => {
    const refusal = refusalOf(() =>
      runWithRequestScope(undefined, () => getBaseUrl())
    );
    expect(refusal.code).toBe("CONFIGURATION_ERROR");
    expect(refusal.publicMessage).toContain("NEXT_PUBLIC_APP_URL");
    expect(refusal.publicMessage).not.toContain("localhost:3000");
  });

  it("does not use a request pinned outside the job", () => {
    // A job started from inside a request clears the scope; nothing it builds
    // may borrow the address of the request that set it going.
    vi.stubEnv("NODE_ENV", "development");
    const origin = runWithRequestScope(sentTo("localhost:3005"), () =>
      runWithRequestScope(undefined, () => getPublicOrigin())
    );
    expect(origin).toBeNull();
  });
});

describe("getBaseUrl", () => {
  describe("priority chain", () => {
    it("uses the override when provided", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "https://env.example.com";
      expect(getBaseUrl("https://override.example.com")).toBe(
        "https://override.example.com"
      );
    });

    it("falls back to env.NEXT_PUBLIC_APP_URL when override is missing", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "https://env.example.com";
      expect(getBaseUrl()).toBe("https://env.example.com");
    });

    it("falls back to env when override is empty string", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "https://env.example.com";
      expect(getBaseUrl("")).toBe("https://env.example.com");
    });

    it("falls back to env when override is whitespace-only", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "https://env.example.com";
      expect(getBaseUrl("   ")).toBe("https://env.example.com");
    });

    it("falls back to env when override is null", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "https://env.example.com";
      expect(getBaseUrl(null)).toBe("https://env.example.com");
    });

    it("never guesses localhost when nothing is set", () => {
      expect(getPublicOrigin()).toBeNull();
      expect(() => getBaseUrl()).toThrow(/NEXT_PUBLIC_APP_URL/);
    });

    it("treats a whitespace-only env as unset, not as an address", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "   ";
      expect(getPublicOrigin()).toBeNull();
    });
  });

  describe("normalisation", () => {
    it("strips a single trailing slash", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "https://example.com/";
      expect(getBaseUrl()).toBe("https://example.com");
    });

    it("strips multiple trailing slashes", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "https://example.com///";
      expect(getBaseUrl()).toBe("https://example.com");
    });

    it("trims surrounding whitespace from env", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "  https://example.com/  ";
      expect(getBaseUrl()).toBe("https://example.com");
    });

    it("trims surrounding whitespace from override", () => {
      expect(getBaseUrl("  https://override.example.com/  ")).toBe(
        "https://override.example.com"
      );
    });

    it("preserves paths after the host", () => {
      mockEnv.NEXT_PUBLIC_APP_URL = "https://example.com/cms/";
      expect(getBaseUrl()).toBe("https://example.com/cms");
    });
  });
});
