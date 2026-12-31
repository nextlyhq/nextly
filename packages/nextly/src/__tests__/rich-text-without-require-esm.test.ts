/**
 * A booted Nextly renders rich text on a Node that can't `require()` an ES
 * module.
 *
 * A host may turn `require(esm)` off: AWS Lambda, and so Vercel functions,
 * start Node with `--no-experimental-require-module`. Core loads the blocks
 * engine's root on demand with `require`, which cannot load it there, so the
 * service boot loads it with `import()` before any service runs. A read that
 * answers rich text as HTML is the first use of the engine here.
 *
 * Judged on the BUILT package, booted in a process of its own started with
 * that flag, as an app on such a host runs it: `nextly/testing` boots an
 * in-memory SQLite site through the same service boot an app's first request
 * does. The control: the child reports that `require(esm)` is really off
 * there.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type { RichTextValue } from "../collections/fields/types/rich-text";
import { convertRichTextToHtml } from "../shared/lib/rich-text-html";

/** Bold text, a colour and a link: three of the converter's calls into the engine. */
const DOCUMENT: RichTextValue = {
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", text: "bold", format: 1 },
          { type: "text", text: "red", style: "color: #ff0000" },
          {
            type: "link",
            url: "https://example.com/",
            children: [{ type: "text", text: "a link" }],
          },
        ],
      },
    ],
  },
};

/** Starts the child's line holding its answer, among the boot's own log lines. */
const RESULT_MARK = "RICH_TEXT_RESULT ";

describe("rich text where require(esm) is turned off", () => {
  it("is answered as HTML by a booted site, as where require(esm) is on", () => {
    const script = `
      const { createTestNextly } = await import("nextly/testing");
      const { defineCollection, richText, text } = await import("nextly/config");
      const out = { requireModule: process.features.require_module };
      const t = await createTestNextly({
        collections: [
          defineCollection({
            slug: "rtw_notes",
            fields: [text({ name: "title" }), richText({ name: "body" })],
          }),
        ],
      });
      try {
        const created = await t.nextly.create({
          collection: "rtw_notes",
          overrideAccess: true,
          data: { title: "Note", body: JSON.parse(process.env.RICH_TEXT) },
        });
        const read = await t.nextly.findByID({
          collection: "rtw_notes",
          id: created.item.id,
          overrideAccess: true,
          richTextFormat: "html",
        });
        out.body = read.body;
      } finally {
        await t.destroy();
      }
      // On a line of its own, behind a marker: the boot writes its own log
      // lines to the same stream.
      process.stdout.write("\\n" + process.env.RESULT_MARK + JSON.stringify(out) + "\\n");
    `;
    const run = spawnSync(
      process.execPath,
      [
        "--no-experimental-require-module",
        "--no-warnings",
        "--input-type=module",
        "-e",
        script,
      ],
      {
        cwd: resolve(import.meta.dirname, "../.."),
        env: {
          ...process.env,
          RICH_TEXT: JSON.stringify(DOCUMENT),
          RESULT_MARK,
          NODE_OPTIONS: "",
        },
        encoding: "utf8",
        timeout: 90_000,
      }
    );
    expect(run.status, run.stderr).toBe(0);
    const result = run.stdout
      .split("\n")
      .find(line => line.startsWith(RESULT_MARK));
    expect(result, run.stdout).toBeDefined();
    const out = JSON.parse((result ?? "").slice(RESULT_MARK.length)) as Record<
      string,
      unknown
    >;
    expect(out.requireModule).toBe(false);
    expect(out.body).toBe(convertRichTextToHtml(DOCUMENT));
    expect(out.body).toMatch(/<strong\b/);
  }, 120_000);
});
