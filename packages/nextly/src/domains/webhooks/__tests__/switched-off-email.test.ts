/**
 * The words of the email about a webhook the site switched off: how long
 * events are kept as the site configures it, never a fixed number, and how
 * to resend them.
 */
import { describe, expect, it } from "vitest";

import { switchedOffMessage } from "../switched-off-email";

const INPUT = {
  webhookId: "wh_1",
  name: "Stock sync",
  host: "pos.example.com",
  at: "2026-11-26T21:47:00.000Z",
  failingSince: "2026-11-25T21:10:00.000Z",
  failures: 9,
  reason: "503 Service Unavailable",
};
const DAY = 24 * 60 * 60 * 1000;
const RESEND = "Once it’s turned back on, you’ll be offered to resend them.";

describe("the switch-off email", () => {
  it("says the configured retention", () => {
    const text = (ms: number | false) =>
      switchedOffMessage(INPUT, null, ms).plainText;
    expect(text(30 * DAY)).toContain(
      `Events sent while it’s disabled are kept for 30 days. ${RESEND}`
    );
    expect(text(7 * DAY)).toContain(
      `Events sent while it’s disabled are kept for 7 days. ${RESEND}`
    );
    expect(text(DAY)).toContain("are kept for 1 day.");
    // Retention off: kept, with no number.
    expect(text(false)).toContain(
      `Events sent while it’s disabled are kept. ${RESEND}`
    );
  });

  it("names the endpoint, its host and its page, in UTC", () => {
    const message = switchedOffMessage(INPUT, "https://site.example", 30 * DAY);
    expect(message.subject).toBe("Webhook disabled: Stock sync");
    expect(message.plainText).toContain("Address: pos.example.com");
    expect(message.plainText).toContain(
      "9 deliveries failed for good, the last at 26 Nov 2026, 21:47 UTC (error: 503 Service Unavailable)."
    );
    expect(message.plainText).toContain(
      "Open the endpoint: https://site.example/admin/settings/webhooks/edit/wh_1"
    );
  });
});
