// @vitest-environment jsdom
/**
 * A send the log took reads "Written to the log", naming the local or
 * staging site whose environment writes every email there, never "Sent";
 * on a production site, or one whose environment isn't known, it names no
 * site. A send through a provider still reads "Sent".
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { activityRow, whatHappened } from "../activity-model";

vi.mock("@admin/hooks/useAdminDateFormatter", () => ({
  formatDateWithAdminTimezone: (value: Date | string) =>
    new Date(value).toISOString(),
}));
import { ActivityList } from "../ActivityList";

const NOW = new Date("2026-12-13T12:00:00.000Z");

function row(
  kind: "delivery" | "queued",
  type: string,
  status: "sent" | "failed" = "sent"
) {
  return activityRow({
    kind,
    id: `${kind}-${type}-${status}`,
    createdAt: "2026-12-13T11:00:00.000Z",
    status,
    template: { slug: "password-reset" },
    provider: { id: null, type, origin: "code" },
    recipientKinds: ["to"],
    failureReason: status === "failed" ? "Refused" : null,
    attempts: kind === "queued" ? 1 : null,
    nextAttemptAt: null,
    erased: false,
  });
}

describe("a send the log took", () => {
  it.each([
    ["local", "Written to the log (local site)"],
    ["staging", "Written to the log (staging site)"],
    ["production", "Written to the log"],
    [undefined, "Written to the log"],
  ] as const)("on a %s site reads %j", (environment, title) => {
    for (const kind of ["delivery", "queued"] as const) {
      expect(whatHappened(row(kind, "log"), NOW, environment)).toEqual({
        title,
      });
    }
  });

  it("is a row of the delivery log in those words", () => {
    render(
      <ActivityList
        rows={[row("delivery", "log"), row("delivery", "smtp")]}
        names={{ template: () => undefined, provider: () => undefined }}
        now={NOW}
        isLoading={false}
        filtered={false}
        hasMore={false}
        isLoadingMore={false}
        onLoadMore={() => undefined}
        environment="local"
      />
    );
    expect(
      screen.getAllByText("Written to the log (local site)").length
    ).toBeGreaterThan(0);
    // The send through a provider keeps its words.
    expect(screen.getAllByText("Sent").length).toBeGreaterThan(0);
  });

  it("that failed still reads as failed, and a provider's send as sent", () => {
    expect(
      whatHappened(row("delivery", "log", "failed"), NOW, "local")
    ).toEqual({ title: "Failed", detail: "Refused" });
    expect(whatHappened(row("delivery", "smtp"), NOW, "local")).toEqual({
      title: "Sent",
    });
  });
});
