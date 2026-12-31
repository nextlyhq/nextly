/**
 * When the SVG sanitiser cannot run, the upload is refused, and the
 * refusal's log detail carries the operator's explanation (what failed and
 * what to change on the host), not the generic public message.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../errors/nextly-error";

import { validateAndSanitizeUpload } from "./validate-upload";

const OPERATOR_DETAIL =
  "The SVG sanitiser could not run. Set NODE_OPTIONS=--experimental-require-module on this host.";

vi.mock("./sanitize-svg", async importOriginal => ({
  ...(await importOriginal<typeof import("./sanitize-svg")>()),
  sanitizeSvg: vi.fn(() =>
    Promise.reject(
      new NextlyError({
        code: "INTERNAL_ERROR",
        publicMessage: "An unexpected error occurred.",
        logMessage: OPERATOR_DETAIL,
      })
    )
  ),
}));

describe("validateAndSanitizeUpload when the SVG sanitiser cannot run", () => {
  it("refuses the SVG and logs the sanitiser's own explanation", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1"/></svg>',
      "utf8"
    );

    const result = await validateAndSanitizeUpload(
      { buffer: svg, filename: "logo.svg", mimeType: "image/svg+xml" },
      {
        allowedMimeTypes: undefined,
        additionalMimeTypes: undefined,
        maxSize: 10 * 1024 * 1024,
        maxSvgSize: 2 * 1024 * 1024,
      }
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]?.code).toBe("SVG_SANITIZATION_FAILED");
    expect(result.logContext).toMatchObject({
      reason: "sanitizer-threw",
      cause: OPERATOR_DETAIL,
    });
  });
});
