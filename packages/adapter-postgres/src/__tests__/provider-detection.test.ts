// Tests for PostgreSQL provider auto-detection.
// Detects Neon, Supabase, or standard PG from the host the adapter connects
// to and applies appropriate connection defaults. The adapter reads the host
// from the connection string or the `host` option (`adapter.test.ts` covers
// that end).
import { describe, it, expect } from "vitest";

import { detectPostgresProvider, getProviderDefaults } from "../provider";

describe("detectPostgresProvider", () => {
  it("detects standard PostgreSQL for localhost", () => {
    expect(detectPostgresProvider("localhost")).toBe("standard");
  });

  it("detects standard PostgreSQL for Docker", () => {
    expect(detectPostgresProvider("127.0.0.1")).toBe("standard");
  });

  it("detects Neon from its host", () => {
    expect(
      detectPostgresProvider("ep-cool-darkness-123.us-east-2.aws.neon.tech")
    ).toBe("neon");
  });

  it("detects Neon's pooled host", () => {
    expect(
      detectPostgresProvider(
        "ep-cool-darkness-123-pooler.us-east-2.aws.neon.tech"
      )
    ).toBe("neon");
  });

  it("detects Supabase's pooler host", () => {
    expect(detectPostgresProvider("aws-0-us-east-1.pooler.supabase.com")).toBe(
      "supabase"
    );
  });

  it("detects Supabase's direct host", () => {
    expect(detectPostgresProvider("db.abcdef.supabase.co")).toBe("supabase");
  });

  it("reads a host in any case, and with the root's trailing dot", () => {
    expect(detectPostgresProvider("EP-X.US-EAST-2.AWS.NEON.TECH.")).toBe(
      "neon"
    );
  });

  it("returns standard for unknown hosts", () => {
    expect(detectPostgresProvider("my-custom-db.example.com")).toBe("standard");
  });

  // A name that only contains a provider's domain, or ends with it without
  // the dot, is someone else's host.
  it("returns standard for a host that only mentions a provider's domain", () => {
    for (const host of [
      "neon.tech.example.com",
      "myneon.tech",
      "supabase.co.example.com",
      "notsupabase.com",
      "neon.internal",
      "supabase.internal",
    ]) {
      expect(detectPostgresProvider(host), host).toBe("standard");
    }
  });

  it("returns standard when no host is known", () => {
    expect(detectPostgresProvider(undefined)).toBe("standard");
    expect(detectPostgresProvider("")).toBe("standard");
  });

  it("respects explicit provider override", () => {
    expect(detectPostgresProvider("localhost", "neon")).toBe("neon");
  });

  it("respects explicit supabase override", () => {
    expect(detectPostgresProvider("localhost", "supabase")).toBe("supabase");
  });

  it("ignores invalid override", () => {
    expect(detectPostgresProvider("ep-test.neon.tech", "invalid")).toBe("neon");
  });
});

describe("getProviderDefaults", () => {
  it("returns standard defaults", () => {
    const defaults = getProviderDefaults("standard");
    expect(defaults.ssl).toBe(false);
    expect(defaults.poolMax).toBe(10);
    expect(defaults.retryAttempts).toBe(3);
  });

  it("returns Neon defaults with SSL and more retries", () => {
    const defaults = getProviderDefaults("neon");
    expect(defaults.ssl).toBe(true);
    expect(defaults.poolMax).toBe(5);
    expect(defaults.connectionTimeoutMs).toBe(20000);
    expect(defaults.retryAttempts).toBe(5);
  });

  it("returns Supabase defaults with SSL", () => {
    const defaults = getProviderDefaults("supabase");
    expect(defaults.ssl).toBe(true);
    expect(defaults.poolMax).toBe(5);
    expect(defaults.retryAttempts).toBe(3);
  });
});

describe("getProviderDefaults inside next build", () => {
  it("waits 30 s or more, under Next.js's 60 s page limit, for every provider on Vercel and off it", () => {
    for (const serverless of [true, false]) {
      for (const provider of ["standard", "neon", "supabase"] as const) {
        const wait = getProviderDefaults(provider, {
          serverless,
          build: true,
        }).connectionTimeoutMs;
        expect(wait).toBeGreaterThanOrEqual(30_000);
        expect(wait).toBeLessThan(60_000);
      }
    }
  });

  it("keeps every other setting where the build runs", () => {
    for (const serverless of [true, false]) {
      for (const provider of ["standard", "neon", "supabase"] as const) {
        const running = getProviderDefaults(provider, { serverless });
        const building = getProviderDefaults(provider, {
          serverless,
          build: true,
        });
        expect({ ...building, connectionTimeoutMs: 0 }).toEqual({
          ...running,
          connectionTimeoutMs: 0,
        });
      }
    }
  });
});

describe("getProviderDefaults inside serverless functions", () => {
  it("gives every provider the serverless pool: 3 connections, none kept, 5 s idle", () => {
    for (const provider of ["standard", "neon", "supabase"] as const) {
      const defaults = getProviderDefaults(provider, { serverless: true });
      expect(defaults).toMatchObject({
        poolMax: 3,
        poolMin: 0,
        idleTimeoutMs: 5000,
      });
    }
  });

  it("keeps each provider's other settings, and waits 5 s for a connection except on Neon", () => {
    for (const provider of ["standard", "neon", "supabase"] as const) {
      const own = getProviderDefaults(provider);
      const serverless = getProviderDefaults(provider, { serverless: true });
      expect(serverless).toEqual({
        ...own,
        poolMax: 3,
        poolMin: 0,
        idleTimeoutMs: 5000,
        // Neon keeps its own: the same setting bounds opening a connection,
        // and a Neon compute waking from suspend needs longer.
        connectionTimeoutMs: provider === "neon" ? 20000 : 5000,
      });
    }
    // The serverless wait is shorter than a long-running server's.
    expect(getProviderDefaults("standard").connectionTimeoutMs).toBe(15000);
  });

  it("leaves a long-running server's pool as the provider sets it", () => {
    expect(getProviderDefaults("standard", { serverless: false })).toEqual(
      getProviderDefaults("standard")
    );
    expect(getProviderDefaults("standard")).toMatchObject({
      poolMax: 10,
      poolMin: 0,
      idleTimeoutMs: 30000,
    });
  });
});
