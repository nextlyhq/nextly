/**
 * The tags of the cached reads a stored page's postponed state holds, read as
 * the installed Next.js writes that state: plain or compressed resume data,
 * none at all, and forms this does not know, which add no tags.
 */
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  setNextlyLogger,
  type NextlyLogger,
} from "../../../observability/logger";
import { resumeDataTags } from "../resume-data-tags";

/** What `stringifyResumeDataCache` writes for these reads. */
function resumeData(
  cache: Record<string, readonly string[]>,
  fetch: Record<string, readonly string[]> = {}
): string {
  return JSON.stringify({
    store: {
      fetch: Object.fromEntries(
        Object.entries(fetch).map(([key, tags]) => [key, { tags }])
      ),
      cache: Object.fromEntries(
        Object.entries(cache).map(([key, tags]) => [
          key,
          {
            entry: {
              value: "",
              tags,
              stale: 300,
              timestamp: 1,
              expire: 9,
              revalidate: 9,
            },
          },
        ])
      ),
      encryptedBoundArgs: {},
    },
  });
}

/** A route's fallback shell: `<length>:<postponed string><resume data>`. */
function shellWith(data: string): { kind: string; postponed: string } {
  const postponed = '11["slug"]null';
  return {
    kind: "APP_PAGE",
    postponed: `${postponed.length}:${postponed}${data}`,
  };
}

const READS = {
  styles: ["nextly:single:site-style"],
  page: ["nextly:block-pages", "nextly:single:site-style"],
  code: ["nextly:single:page-builder-site-code"],
};

afterEach(() => setNextlyLogger(undefined));

describe("the tags of a stored page's reads", () => {
  it("are read from compressed resume data, as Next.js writes it by default", () => {
    const shell = shellWith(deflateSync(resumeData(READS)).toString("base64"));
    expect(resumeDataTags(shell)).toEqual([
      "nextly:single:site-style",
      "nextly:block-pages",
      "nextly:single:page-builder-site-code",
    ]);
  });

  it("are read from a fallback shell a production build wrote, whose own tags miss the site style", () => {
    // `.next/server/app/blocks/[[...slug]].meta` of the playground, built by
    // Next.js 16.5.1: the postponed state as it stands, beside its cache tags.
    const shell = JSON.parse(
      readFileSync(
        new URL(
          "./__fixtures__/fallback-shell.next-16.5.1.json",
          import.meta.url
        ),
        "utf8"
      )
    ) as { headers: Record<string, string>; postponed: string };
    expect(shell.headers["x-next-cache-tags"]).not.toContain("site-style");
    expect(resumeDataTags(shell).sort()).toEqual([
      "nextly:@plugin:@nextlyhq/plugin-page-builder:site-css",
      "nextly:@plugin:@nextlyhq/plugin-seo:address-record",
      "nextly:@plugin:@nextlyhq/plugin-seo:settings",
      "nextly:block-pages",
      "nextly:media",
      "nextly:posts",
      "nextly:single:page-builder-site-code",
      "nextly:single:site-style",
    ]);
  });

  it("are read from resume data written without compression", () => {
    expect(resumeDataTags(shellWith(resumeData(READS)))).toEqual([
      "nextly:single:site-style",
      "nextly:block-pages",
      "nextly:single:page-builder-site-code",
    ]);
  });

  it("include those of the fetches it holds", () => {
    const data = resumeData({}, { "https://x/a": ["posts"] });
    expect(resumeDataTags(shellWith(data))).toEqual(["posts"]);
  });

  it("skip the postponed string, however it reads", () => {
    // A postponed string that looks like resume data is not read as it.
    const decoy = resumeData({ decoy: ["decoy"] });
    const value = { postponed: `${decoy.length}:${decoy}${resumeData(READS)}` };
    expect(resumeDataTags(value)).not.toContain("decoy");
    expect(resumeDataTags(value)).toContain("nextly:single:site-style");
  });

  it.each([
    ["a value with no postponed state", { kind: "APP_PAGE", html: "<p></p>" }],
    ["a page that held no reads", shellWith("null")],
    ["a postponed state with no resume data after it", shellWith("")],
    ["a postponed state without its length", { postponed: "null" }],
    ["no value at all", null],
  ])("are none for %s", (_name, value) => {
    expect(resumeDataTags(value)).toEqual([]);
  });

  it("are none, said once at debug level, where the resume data is in a form not known here", () => {
    const logger: NextlyLogger = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    };
    setNextlyLogger(logger);
    expect(resumeDataTags(shellWith("not base64 deflate"))).toEqual([]);
    expect(resumeDataTags(shellWith('{"store": '))).toEqual([]);
    expect(resumeDataTags(shellWith('{"store": 4}'))).toEqual([]);
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });
});
