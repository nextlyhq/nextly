/**
 * The largest file an upload can send, as the server works it out for the
 * admin: the site's `limits.fileSize`, and, where the host refuses a larger
 * request body before Nextly runs, what that body leaves for the file.
 *
 * The host's limit is Vercel's 4.5 MB only where Vercel's own environment
 * says the server runs there; a site names another (a plan or a proxy with a
 * different limit) in `limits.requestBody`. The separating cases: off Vercel
 * the host adds nothing, on Vercel the lower of the two wins, and a site's own
 * body limit replaces Vercel's in both directions.
 */
import { describe, expect, it } from "vitest";

import { uploadLimitFor } from "./upload-limit";

const MB = 1024 * 1024;
const VERCEL_BODY = 4.5 * 1000 * 1000;
/** What a multipart request needs beside the file. */
const ROOM = 64 * 1024;

describe("the largest file an upload can send", () => {
  it("is the site's fileSize where the host adds no limit of its own", () => {
    expect(uploadLimitFor(undefined, {})).toBe(10 * MB);
    expect(uploadLimitFor({ limits: { fileSize: "20mb" } }, {})).toBe(20 * MB);
  });

  it("is what Vercel's request body leaves for the file, on Vercel, when that is lower", () => {
    expect(uploadLimitFor(undefined, { VERCEL: "1" })).toBe(VERCEL_BODY - ROOM);
  });

  it("stays the site's fileSize on Vercel when that is lower", () => {
    expect(
      uploadLimitFor({ limits: { fileSize: "2mb" } }, { VERCEL: "1" })
    ).toBe(2 * MB);
  });

  it("takes Vercel's limit only from Vercel's own environment", () => {
    for (const VERCEL of ["", "0", "true", "yes"]) {
      expect(uploadLimitFor(undefined, { VERCEL })).toBe(10 * MB);
    }
  });

  it("takes a site's own request body limit in place of Vercel's, higher or lower", () => {
    expect(
      uploadLimitFor({ limits: { requestBody: "100mb" } }, { VERCEL: "1" })
    ).toBe(10 * MB);
    expect(
      uploadLimitFor({ limits: { requestBody: "1mb" } }, { VERCEL: "1" })
    ).toBe(1 * MB - ROOM);
    // Off Vercel too: a proxy in front of the site.
    expect(uploadLimitFor({ limits: { requestBody: "8mb" } }, {})).toBe(
      8 * MB - ROOM
    );
  });
});
