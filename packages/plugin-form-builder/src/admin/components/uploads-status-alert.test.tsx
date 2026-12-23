// @vitest-environment jsdom
/**
 * The Forms admin's alert names the fix that fits where the site runs: a
 * private Vercel Blob store on Vercel, an S3 or R2 bucket elsewhere. A fixed
 * sentence naming S3 everywhere would send a Vercel site to the wrong storage.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UploadsStatusAlert } from "./uploads-status-alert";

const DOCS =
  "https://nextlyhq.com/docs/plugins/form-builder#where-visitors-files-are-kept";

function answering(status: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ docs: DOCS, ...status }))
  );
  render(<UploadsStatusAlert />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the uploads alert", () => {
  it("sends a site on Vercel to a private Blob store", async () => {
    answering({ ok: false, problem: "ephemeral-disk", host: "Vercel" });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("a private Vercel Blob store");
    expect(alert.textContent).not.toContain("S3");
  });

  it("sends a site elsewhere to a bucket with no public address", async () => {
    answering({ ok: false, problem: "ephemeral-disk", host: "Netlify" });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "an S3 or R2 bucket with no public address"
    );
    expect(alert.textContent).not.toContain("Vercel");
  });
});
