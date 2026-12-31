/**
 * The log transport's line says why the email is in the log: no provider is
 * set up, or the site's environment writes every email there ("local site",
 * "staging site"). Its masking is the same either way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogProvider } from "../services/providers/log-provider";

const message = {
  to: "person@example.com",
  from: "app@example.com",
  subject: "Reset your password",
  html: "<p>token=abc123</p>",
};

describe("the log line", () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("says no provider is set up, where none is", async () => {
    await createLogProvider({ includeBody: false, maskAddresses: false }).send(
      message
    );
    expect(lines.join("\n")).toContain(
      "[nextly/email] no provider configured, message written to the log:"
    );
  });

  it.each(["local", "staging"] as const)(
    "names the %s site that wrote it to the log, and no missing provider",
    async site => {
      await createLogProvider({
        includeBody: false,
        maskAddresses: false,
        site,
      }).send(message);
      const output = lines.join("\n");
      expect(output).toContain(
        `[nextly/email] message written to the log (${site} site):`
      );
      expect(output).not.toContain("no provider configured");
    }
  );

  it("masks the addresses and leaves out the body on a site's line as on any other", async () => {
    await createLogProvider({
      includeBody: false,
      maskAddresses: true,
      site: "staging",
    }).send(message);
    const output = lines.join("\n");
    expect(output).not.toContain("person@example.com");
    expect(output).not.toContain("token=abc123");
  });
});
