/** What the log says of structured data left out: once, and nothing private. */
import type { PageMetadataInput } from "@nextlyhq/plugin-sdk";
import { expect, it, vi } from "vitest";

import type { StructuredDataProblem } from "../graph";
import { warnOfLeftOut } from "../left-out";

const problem: StructuredDataProblem = {
  type: "blogPosting",
  detail: "author",
  message: "Missing: author.",
  fix: "access",
  field: "author",
};

const page = (id: string): PageMetadataInput => ({
  path: `/blog/${id}`,
  source: {
    kind: "entry",
    collection: "posts",
    entry: { id, title: "Secret plans", author: "author-id" },
  },
  code: {},
  derived: {},
});

it("names the type, the detail and the reason once for a content type, whatever page met it", () => {
  const warn = vi.fn();
  const ctx = { logger: { warn } } as never;

  warnOfLeftOut(ctx, { chosen: "automatic", problems: [problem] }, page("a"));
  expect(warn).not.toHaveBeenCalled();

  warnOfLeftOut(ctx, { chosen: "type", problems: [problem] }, page("a"));
  warnOfLeftOut(ctx, { chosen: "type", problems: [problem] }, page("b"));
  warnOfLeftOut(
    ctx,
    { chosen: "type", problems: [{ ...problem, fix: "content" }] },
    page("c")
  );

  expect(warn.mock.calls).toEqual([
    [
      `[seo] Pages of "posts" are served without their Blog post structured data: visitors can't read the entry the author links to (not published in the page's language, not public, or gone). SEO › Problems lists the pages.`,
    ],
    [
      `[seo] Pages of "posts" are served without their Blog post structured data: a page has no author. SEO › Problems lists the pages.`,
    ],
  ]);
});
