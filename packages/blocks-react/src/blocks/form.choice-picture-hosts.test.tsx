// @vitest-environment jsdom
/**
 * A choice's image, under the site's rule for which hosts a page may load
 * from: an address the Image block would refuse is never requested for a
 * choice either, and the choice draws its label alone.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  type BlockHostPolicy,
  createStandaloneContext,
  type FormDrawing,
  type FormFieldDrawing,
  type PageContext,
  type PageForms,
} from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import type { FormProps } from "./form";
import { coreBlocks } from "./index";

async function renderToHtml(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

const PICKED: FormProps = { form: { provider: "acme-forms", ref: "survey" } };

/** A page holding one picked form whose fields are `fields`. */
async function drawn(
  fields: readonly FormFieldDrawing[],
  context: Partial<PageContext> = {},
  hostPolicy?: BlockHostPolicy
): Promise<string> {
  const drawing: FormDrawing = {
    ref: "survey",
    title: "Survey",
    fields,
    submitText: "Send",
    afterSending: { kind: "message", message: "Thanks." },
    encoding: "urlencoded",
  };
  const forms: PageForms = {
    action: "/forms/send",
    document: "page:p1",
    returnTo: "/survey",
    describe: () => Promise.resolve(drawing),
  };
  return renderToHtml(
    <PageRenderer
      document={{
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: [
          {
            id: "form0",
            type: "core/form",
            version: 2,
            props: PICKED as Record<string, unknown>,
          },
        ],
      }}
      blocks={blocks}
      context={createStandaloneContext({ forms, ...context })}
      {...(hostPolicy === undefined ? {} : { hostPolicy })}
    />
  );
}

const PICTURED = [
  { value: "here", label: "Here", image: "media-here" },
  { value: "there", label: "There", image: "media-there" },
];

const resolveMedia: PageContext["resolveMedia"] = id =>
  Promise.resolve(
    id === "media-here"
      ? { url: "https://cdn.example.com/here.webp", width: 10, height: 10 }
      : { url: "https://elsewhere.example.net/there.webp" }
  );

describe("a choice's image and the site's allowed hosts", () => {
  it("draws an image from an allowed host, and leaves one from another out", async () => {
    const out = await drawn(
      [{ name: "spot", label: "Spot", kind: "radio", options: PICTURED }],
      { resolveMedia },
      { remotePatterns: [{ protocol: "https", hostname: "cdn.example.com" }] }
    );
    expect(out).toContain('src="https://cdn.example.com/here.webp"');
    // Never requested: the choice is drawn with its label alone.
    expect(out).not.toContain("elsewhere.example.net");
    const there =
      /<label[^>]*>(?:(?!<\/label>).)*value="there"(?:(?!<\/label>).)*<\/label>/.exec(
        out
      )?.[0] ?? "";
    expect(there).toContain(">There<");
    expect(there).not.toContain("<img");
  });

  it("draws every image where the site names no hosts", async () => {
    const out = await drawn(
      [{ name: "spot", label: "Spot", kind: "radio", options: PICTURED }],
      { resolveMedia }
    );
    expect(out).toContain("https://elsewhere.example.net/there.webp");
  });
});
