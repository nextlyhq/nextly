// @vitest-environment jsdom
/**
 * The retention line: each record's window as the configuration sets it,
 * and the way to change it.
 *
 * @module components/features/activity-log/__tests__/RetentionLine.test
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  RETENTION_DOCS_URL,
  RetentionLine,
  windowWords,
} from "../RetentionLine";

const DAY = 24 * 60 * 60 * 1000;

describe("the retention line", () => {
  it("names each record's window as the configuration sets it", () => {
    const { container } = render(
      <RetentionLine
        retention={{
          activityMaxAgeMs: 90 * DAY,
          securityMaxAgeMs: 180 * DAY,
          agentReadsMaxAgeMs: 30 * DAY,
        }}
      />
    );
    expect(container.textContent).toBe(
      "Kept for: Activity: 90 days · Sign-ins and security: 180 days · Agents’ reads: 30 days · Set in your configuration. How to change it (opens in a new tab)"
    );
    expect(
      screen
        .getByRole("link", { name: /How to change it/ })
        .getAttribute("href")
    ).toBe(RETENTION_DOCS_URL);
  });

  it("names a configured window and one kept forever", () => {
    const { container } = render(
      <RetentionLine
        retention={{
          activityMaxAgeMs: 365 * DAY,
          securityMaxAgeMs: false,
          agentReadsMaxAgeMs: 30 * DAY,
        }}
      />
    );
    expect(container.textContent).toContain(
      "Activity: 365 days · Sign-ins and security: kept forever · Agents’ reads: 30 days"
    );
  });

  it("says a window that isn't whole days in hours", () => {
    expect(windowWords(36 * 60 * 60 * 1000)).toBe("36 hours");
    expect(windowWords(DAY)).toBe("1 day");
    expect(windowWords(90 * 60 * 1000)).toBe("90 minutes");
  });

  it("names no window it wasn't told, and still says where they are set", () => {
    const { container } = render(<RetentionLine retention={undefined} />);
    expect(container.textContent).toBe(
      "How long rows are kept is set in your configuration. How to change it (opens in a new tab)"
    );
    expect(container.textContent).not.toMatch(/\d+ days/);
  });
});
