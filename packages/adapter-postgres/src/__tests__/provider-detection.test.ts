// Tests for PostgreSQL provider auto-detection.
// Detects Neon, Supabase, or standard PG from DATABASE_URL pattern
// and applies appropriate connection defaults.
import { describe, it, expect } from "vitest";

import { detectPostgresProvider, getProviderDefaults } from "../provider";

describe("detectPostgresProvider", () => {
  it("detects standard PostgreSQL for localhost", () => {
    expect(
      detectPostgresProvider(
        "postgresql://postgres:postgres@localhost:5432/nextly"
      )
    ).toBe("standard");
  });

  it("detects standard PostgreSQL for Docker", () => {
    expect(
      detectPostgresProvider("postgresql://postgres:postgres@127.0.0.1:5432/db")
    ).toBe("standard");
  });

  it("detects Neon from URL", () => {
    expect(
      detectPostgresProvider(
        "postgresql://user:pass@ep-cool-darkness-123.us-east-2.aws.neon.tech/db"
      )
    ).toBe("neon");
  });

  it("detects Neon pooler URL", () => {
    expect(
      detectPostgresProvider(
        "postgresql://user:pass@ep-cool-darkness-123-pooler.us-east-2.aws.neon.tech/db"
      )
    ).toBe("neon");
  });

  it("detects Supabase pooler URL", () => {
    expect(
      detectPostgresProvider(
        "postgresql://postgres.abcdef:pass@aws-0-us-east-1.pooler.supabase.com:6543/postgres"
      )
    ).toBe("supabase");
  });

  it("detects Supabase direct connection", () => {
    expect(
      detectPostgresProvider(
        "postgresql://postgres:pass@db.abcdef.supabase.co:5432/postgres"
      )
    ).toBe("supabase");
  });

  it("returns standard for unknown hosts", () => {
    expect(
      detectPostgresProvider(
        "postgresql://user:pass@my-custom-db.example.com/db"
      )
    ).toBe("standard");
  });

  it("respects explicit provider override", () => {
    expect(detectPostgresProvider("postgresql://localhost/db", "neon")).toBe(
      "neon"
    );
  });

  it("respects explicit supabase override", () => {
    expect(
      detectPostgresProvider("postgresql://localhost/db", "supabase")
    ).toBe("supabase");
  });

  it("ignores invalid override", () => {
    expect(
      detectPostgresProvider(
        "postgresql://user:pass@ep-test.neon.tech/db",
        "invalid"
      )
    ).toBe("neon");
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
