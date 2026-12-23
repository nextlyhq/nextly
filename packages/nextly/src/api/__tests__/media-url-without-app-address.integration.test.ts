/**
 * A media URL in an API response needs no app address.
 *
 * Local disk stores a path (`/uploads/...`), which every page resolves on
 * whatever host serves it, so an API response hands it back as the storage
 * gives it. With `NEXT_PUBLIC_APP_URL` unset that must stay true, in
 * production included, and nothing may log an error for it: only a link that
 * leaves the browser, such as one in an email, needs an absolute address.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { getNextlyLogger } from "../../observability/logger";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { pdfDocument } from "../../services/upload-validation/__tests__/format-fixtures";
import { _resetEnvCache } from "../../shared/lib/env";
import { createMediaHandlers } from "../media-handlers";

const ORIGIN = "http://localhost";

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined);
    _resetEnvCache();
    t = await createTestNextly({
      ...(dialect === "sqlite" ? {} : { dialect }),
      // The Public role with its seeded `read-media`, so a visitor may list.
      seedPublic: true,
    });
    const pdf = pdfDocument("no-address");
    await t.nextly.media.upload({
      file: {
        data: pdf,
        name: "no-address.pdf",
        mimetype: "application/pdf",
        size: pdf.length,
      },
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    _resetEnvCache();
    await t?.destroy();
  });

  it("lists a local file at the path the storage gives, with no error logged, in production", async () => {
    // After boot: the boot validates the environment once, and production
    // asks for settings this test has no use for.
    vi.stubEnv("NODE_ENV", "production");
    const errors = vi.spyOn(getNextlyLogger(), "error");

    // The public media list a visitor reads, as a site's pages fetch it.
    const response = await createMediaHandlers({ requireAuth: false }).GET(
      new Request(`${ORIGIN}/api/media`, { headers: { origin: ORIGIN } }),
      { params: Promise.resolve({ path: [] }) }
    );
    const body = (await response.json()) as {
      items?: { url?: string }[];
    };

    expect(response.status).toBe(200);
    const urls = (body.items ?? []).map(item => item.url);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).toMatch(/^\/uploads\//);
    expect(errors).not.toHaveBeenCalled();
  });
});
