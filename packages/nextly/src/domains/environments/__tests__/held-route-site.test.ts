/**
 * The held route's environment facts (`site`), which the admin's environment
 * mark draws on every page for every signed-in person:
 *
 * - held or not, the answer names the site's environment, where it came
 *   from, the config's label and the stamp, read from the environment
 *   service's one decision;
 * - the colour is the environment's alone: the config's `tone` is never read
 *   into the answer, whatever it says;
 * - the stamp names no project, which the route never tells;
 * - what the site sends is the rule its senders follow: a staging site with
 *   no test inbox writes its email to the log, not to a test inbox.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteEnvironmentState } from "../service";

const site = vi.hoisted(() => ({
  state: null as unknown,
  held: false,
  config: null as unknown,
  // The test inbox: the catch-all address a staging site sends to.
  address: null as string | null,
}));

vi.mock("../../../auth/middleware", () => ({
  requireAuthentication: async () => ({
    authMethod: "session",
    userId: "user-1",
  }),
  isErrorResponse: (value: object) => "statusCode" in value,
}));
vi.mock("../../../di/service-access", () => ({
  getService: () => ({}),
}));
vi.mock("../current", () => ({
  currentSiteEnvironment: async () => site.state,
}));
vi.mock("../catch-all/store", () => ({
  readCatchAllAddress: async () => site.address,
}));
vi.mock("../held/gate", () => ({
  siteHeldGate: {
    now: async () => ({ held: site.held, holdsWaiting: site.held }),
  },
}));
vi.mock("../held/answer", () => ({
  readHeldAnswer: async () =>
    site.held
      ? {
          held: true,
          environment: "staging",
          source: "config",
          runMode: null,
          reason: {
            kind: "differs-from-stamp",
            stamped: "production",
            environment: "staging",
          },
          sameDatabase: false,
          waiting: [],
          adopt: { may: false, ask: [] },
        }
      : { held: false },
}));
vi.mock("../../../route-handler/handler-config", () => ({
  getHandlerConfig: () => site.config,
}));
vi.mock("../../../init/production-start", () => ({
  isProductionStart: () => true,
}));

import { getHeldSite } from "../../../api/environment-held";

/** The environment service's decision for a staging site set by `NEXTLY_ENV`. */
function stagingState(): SiteEnvironmentState {
  return {
    environment: "staging",
    source: "config",
    because: "NEXTLY_ENV=staging",
    stamp: {
      environment: "staging",
      stampedAt: "2026-11-14T10:02:00.000Z",
      hostProject: { host: "vercel", id: "prj_harbor" },
    },
    held: false,
    heldReason: null,
    hostProject: null,
    defaults: { email: "catch-all", webhooks: "one-by-one", search: "noindex" },
    stampedNow: false,
  } as unknown as SiteEnvironmentState;
}

/** The route's answer, as JSON. */
async function answer(): Promise<Record<string, unknown>> {
  const response = await getHeldSite(
    new Request("http://localhost/api/environment/held")
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

beforeEach(() => {
  site.state = stagingState();
  site.held = false;
  site.address = "qa@harborcafe.com";
  site.config = {
    admin: { environment: { label: "QA box", tone: "critical" } },
  };
});

describe("the held route's environment facts", () => {
  it("names the environment, its source, the label and the stamp on a site that is not held", async () => {
    const body = await answer();
    expect(body.held).toBe(false);
    expect(body.site).toEqual({
      environment: "staging",
      source: "config",
      hostSetting: null,
      databaseOnThisMachine: null,
      runMode: "next start",
      label: "QA box",
      stamp: { environment: "staging", stampedAt: "2026-11-14T10:02:00.000Z" },
      defaults: {
        email: "catch-all",
        webhooks: "one-by-one",
        search: "noindex",
      },
      changedDefaults: [],
      sends: {
        email: "catch-all",
        emailNeedsTestInbox: false,
        webhooks: "one-by-one",
      },
    });
  });

  it("says a staging site with no test inbox writes its email to the log, by the rule email follows", async () => {
    site.address = null;
    expect((await answer()).site).toMatchObject({
      defaults: { email: "catch-all" },
      sends: { email: "log", emailNeedsTestInbox: true },
    });
  });

  it("says a staging site with a test inbox sends its email there", async () => {
    expect((await answer()).site).toMatchObject({
      sends: { email: "catch-all", emailNeedsTestInbox: false },
    });
  });

  it("carries them beside the held answer while the site is held", async () => {
    site.held = true;
    const body = await answer();
    expect(body).toMatchObject({
      held: true,
      reason: { kind: "differs-from-stamp" },
      site: { environment: "staging", label: "QA box" },
    });
  });

  it("never reads the config's tone, and names no project", async () => {
    const text = JSON.stringify(await answer());
    expect(text).not.toContain("critical");
    expect(text).not.toContain("tone");
    expect(text).not.toContain("prj_harbor");
  });

  it("names no label where the config gives none", async () => {
    site.config = { admin: {} };
    expect((await answer()).site).toMatchObject({ label: null });
  });
});
