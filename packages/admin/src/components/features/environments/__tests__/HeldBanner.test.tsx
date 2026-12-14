/**
 * The held banner, for a person who may adopt the database and one who may
 * not: the title, why the site is held in the stamp's and the deploy's words,
 * what waits, and for the one who may not, whom to ask; the adopt action only
 * in the place left for it, and only for the one who may. Each held reason
 * in its own words, a staging preview on the live database refused, and an
 * answer this admin can't read drawing nothing.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type React from "react";
import { describe, expect, it, vi } from "vitest";

const fetched = vi.hoisted(() => ({
  answer: undefined as unknown,
  paths: [] as string[],
}));

vi.mock("@admin/lib/api/fetcher", async () => {
  const actual = await vi.importActual<typeof import("@admin/lib/api/fetcher")>(
    "@admin/lib/api/fetcher"
  );
  return {
    ...actual,
    fetcher: async (path: string) => {
      fetched.paths.push(path);
      return fetched.answer;
    },
  };
});

// The banner's view and the reading of the answer are fetched by `HeldBanner`
// once the site is held, so each is imported from its own module.
import { HeldBanner } from "../HeldBanner";
import { heldBannerModel } from "../held-banner-model";
import { HeldBannerView } from "../HeldBannerView";

/** The server's answer for a production copy started as staging. */
function stagingCopy(adopt: { may: boolean; ask: string[] }): unknown {
  return {
    held: true,
    environment: "staging",
    source: "config",
    reason: {
      kind: "differs-from-stamp",
      stamped: "production",
      environment: "staging",
    },
    sameDatabase: false,
    waiting: [
      { kind: "email", count: 3 },
      { kind: "webhook-delivery", count: 12 },
    ],
    adopt,
  };
}

function view(answer: unknown, action?: React.ReactNode): HTMLElement {
  const model = heldBannerModel(answer);
  if (model === null) throw new Error("no banner for this answer");
  const { container } = render(
    <HeldBannerView model={model} action={action} />
  );
  const banner = container.querySelector<HTMLElement>("[data-held-banner]");
  if (banner === null) throw new Error("no banner drawn");
  return banner;
}

const ADOPT = <button type="button">This is staging: adopt this copy</button>;

describe("the held banner", () => {
  it("alerts with the warning, and counts what waits in a polite status of its own", () => {
    view(stagingCopy({ may: true, ask: [] }));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This site is held: nothing is sent");
    expect(alert).toHaveTextContent("This deploy says staging.");
    expect(alert).not.toHaveTextContent("Waiting");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Waiting: 3 emails · 12 webhook deliveries"
    );
  });

  it("a staging site set by NEXTLY_ENV on the live database: why it can't be adopted, and nobody to ask", () => {
    const banner = view(
      {
        ...(stagingCopy({ may: false, ask: ["Sara Malik"] }) as object),
        sameDatabase: true,
      },
      ADOPT
    );
    expect(banner).toHaveTextContent(
      "This staging site runs on the live site's own database, not a copy of it, so it can't be adopted"
    );
    expect(banner).not.toHaveTextContent(/Ask /);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("for a person who may adopt: the stamp, the deploy, what waits, and the action in its place", () => {
    const banner = view(stagingCopy({ may: true, ask: [] }), ADOPT);
    expect(banner).toHaveTextContent("This site is held: nothing is sent");
    expect(banner).toHaveTextContent(
      "This database was stamped live. This deploy says staging."
    );
    expect(banner).toHaveTextContent(
      "Waiting: 3 emails · 12 webhook deliveries"
    );
    expect(banner).not.toHaveTextContent(/can adopt/);
    expect(
      screen.getByRole("button", { name: "This is staging: adopt this copy" })
    ).toBeInTheDocument();
  });

  it("for a person who may not: whom to ask, and no action", () => {
    const banner = view(
      stagingCopy({ may: false, ask: ["Sara Malik", "Ali Khan"] }),
      ADOPT
    );
    expect(banner).toHaveTextContent(
      "This database was stamped live. This deploy says staging."
    );
    expect(banner).toHaveTextContent(
      "Only admins and super admins can adopt this copy. Ask Sara Malik or Ali Khan."
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("on live: only super admins, and three names as a list", () => {
    const banner = view({
      held: true,
      environment: "production",
      source: "host",
      reason: {
        kind: "another-host-project",
        host: "vercel",
        sameDatabase: false,
      },
      sameDatabase: false,
      waiting: [{ kind: "email", count: 1 }],
      adopt: { may: false, ask: ["Sara Malik", "Zed Q", "Omar Aziz"] },
    });
    expect(banner).toHaveTextContent(
      "This database was stamped live for another Vercel project. This deploy is a different project."
    );
    expect(banner).toHaveTextContent("Waiting: 1 email");
    expect(banner).toHaveTextContent(
      "Only super admins can adopt a copy as live. Ask Sara Malik, Zed Q or Omar Aziz."
    );
  });

  it("live moved to a new project with its database: what adopting does, and who may", () => {
    const banner = view({
      held: true,
      environment: "production",
      source: "host",
      reason: {
        kind: "another-host-project",
        host: "vercel",
        sameDatabase: true,
      },
      sameDatabase: true,
      waiting: [],
      adopt: { may: false, ask: ["Sara Malik"] },
    });
    expect(banner).toHaveTextContent(
      "This deploy is a new project, on the same database."
    );
    expect(banner).toHaveTextContent(
      "The live site moved to a new project and kept its database."
    );
    expect(banner).toHaveTextContent(
      "Only super admins can adopt this database as live. Ask Sara Malik."
    );
    expect(banner).toHaveTextContent("Waiting: nothing yet");
  });

  it("a staging preview on the live database: why it can't be adopted, and nobody to ask", () => {
    const banner = view(
      {
        ...(stagingCopy({ may: true, ask: [] }) as object),
        source: "host",
        sameDatabase: true,
      },
      ADOPT
    );
    expect(banner).toHaveTextContent(
      "This deploy is a Vercel preview, which runs as staging."
    );
    expect(banner).toHaveTextContent(
      "This staging preview runs on the live site's own database, not a copy of it, so it can't be adopted"
    );
    expect(banner).not.toHaveTextContent(/Ask /);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a bad NEXTLY_ENV: the setting in code, the fix, and nobody to ask", () => {
    const banner = view({
      held: true,
      environment: "production",
      source: "config",
      reason: {
        kind: "unknown-environment-value",
        value: "prod",
        allowed: ["local", "staging", "production"],
      },
      sameDatabase: false,
      waiting: [],
      adopt: { may: false, ask: [] },
    });
    expect(banner).toHaveTextContent(
      "The server setting NEXTLY_ENV is “prod”, which isn't an environment. Set it to local, staging or production, then redeploy."
    );
    expect(screen.getByText("NEXTLY_ENV").tagName).toBe("CODE");
    expect(banner).not.toHaveTextContent(/adopt/);
  });

  it.each([
    [
      "local",
      "next dev",
      "This database was stamped live. This site runs under next dev, so it says local.",
    ],
    [
      "production",
      "next start",
      "This database was stamped local. This site runs under next start, so it says live.",
    ],
  ] as const)(
    "a %s site from where its database is names %s",
    (environment, command, sentence) => {
      const banner = view({
        held: true,
        environment,
        source: "database-location",
        reason: {
          kind: "differs-from-stamp",
          stamped: environment === "local" ? "production" : "local",
          environment,
        },
        sameDatabase: true,
        waiting: [],
        adopt: { may: true, ask: [] },
      });
      expect(banner).toHaveTextContent(sentence);
      expect(screen.getByText(command).tagName).toBe("CODE");
    }
  );

  it("live from a database that is not on this machine, under next dev, says so rather than naming next start", () => {
    const banner = view({
      held: true,
      environment: "production",
      source: "database-location",
      runMode: "next dev",
      reason: {
        kind: "differs-from-stamp",
        stamped: "staging",
        environment: "production",
      },
      sameDatabase: false,
      waiting: [],
      adopt: { may: true, ask: [] },
    });
    expect(banner).toHaveTextContent(
      "This database was stamped staging. Its database is not on this machine, so the site says live."
    );
    expect(banner).not.toHaveTextContent("next start");
  });

  it("any environment on another's own database: why it can't be adopted, and nobody to ask", () => {
    const banner = view({
      held: true,
      environment: "local",
      source: "database-location",
      runMode: "next dev",
      reason: {
        kind: "differs-from-stamp",
        stamped: "production",
        environment: "local",
      },
      sameDatabase: true,
      waiting: [],
      adopt: { may: false, ask: ["Sara Malik"] },
    });
    expect(banner).toHaveTextContent(
      "This site runs on the live site's own database, not a copy of it, so it can't be adopted: that would re-stamp the live database."
    );
    expect(banner).not.toHaveTextContent(/Ask /);
  });

  it("a stamp this version can't read", () => {
    const banner = view({
      held: true,
      environment: "staging",
      source: "config",
      reason: { kind: "stamp-unreadable" },
      sameDatabase: false,
      waiting: [],
      adopt: { may: true, ask: [] },
    });
    expect(banner).toHaveTextContent(
      "This database's stamp can't be read by this version of Nextly."
    );
  });

  it.each([
    ["not held", { held: false }],
    [
      "an unknown reason",
      {
        ...(stagingCopy({ may: true, ask: [] }) as object),
        reason: { kind: "later" },
      },
    ],
    [
      "an unknown environment",
      {
        ...(stagingCopy({ may: true, ask: [] }) as object),
        environment: "preview",
      },
    ],
    ["no answer", null],
  ])("draws nothing for %s", (_, answer) => {
    expect(heldBannerModel(answer)).toBeNull();
  });
});

describe("the held banner on a page", () => {
  function page(): void {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <HeldBanner />
      </QueryClientProvider>
    );
  }

  it("asks whether the site is held, and draws the banner while it is", async () => {
    fetched.answer = stagingCopy({ may: false, ask: ["Sara Malik"] });
    page();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This site is held: nothing is sent"
    );
    expect(fetched.paths).toContain("/environment/held");
  });

  it("draws nothing while the site is not held", async () => {
    fetched.answer = { held: false };
    fetched.paths = [];
    page();
    await vi.waitFor(() =>
      expect(fetched.paths).toContain("/environment/held")
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
