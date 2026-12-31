// @vitest-environment jsdom

/**
 * The icon each block's styles give it reaches the blocks on their context
 * the way the page outline does: a host's own class instance keeps its
 * methods, and the editor keeps its async blocks' outputs from one draw to
 * the next while the styles' icons stay the same.
 *
 * @module style-icon-context.test
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
  type BlockDocument,
  type NamedClass,
} from "@nextlyhq/blocks-engine";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { afterEach, describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks";
import {
  createStandaloneContext,
  defineBlock,
  type PageContext,
  type ResolvedIcon,
} from "./context";
import { resolveLucideIcon } from "./icons/lucide";
import { PageRenderer } from "./page-renderer";
import { createBlockResolver } from "./resolver";

afterEach(cleanup);

/** A site's button style with an arrow. */
function arrowStyle(icon = "lucide:arrow-right"): NamedClass {
  return {
    id: "look-arrow",
    slug: "button-arrow",
    orderIndex: 0,
    blockType: "core/button",
    styles: {},
    icon,
  };
}

/** The site's styles, as a fresh list each draw, as a read hands them. */
const site = (icon?: string) => ({
  breakpoints: { viewport: [], container: [] },
  classes: [arrowStyle(icon)],
});

describe("a style's icon on a host's own context", () => {
  it("keeps the host's methods, called on its own instance", async () => {
    // A method reading a private field throws on anything but the instance
    // itself, so a copy of the context would draw no icon here.
    class HostContext implements PageContext {
      entry = null;
      #icons = resolveLucideIcon;
      resolveMedia(): Promise<null> {
        return Promise.resolve(null);
      }
      resolveEntryPath(): Promise<null> {
        return Promise.resolve(null);
      }
      resolveIcon(id: string): Promise<ResolvedIcon | null> {
        return this.#icons(id);
      }
    }
    const document: BlockDocument = {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "b",
          type: "core/button",
          version: 1,
          props: { label: "Shop", type: "button" },
          classes: ["look-arrow"],
        },
      ],
    };
    const { prelude } = await prerender(
      <PageRenderer
        document={document}
        blocks={createBlockResolver(coreBlocks)}
        context={new HostContext()}
        siteStyles={site()}
      />
    );
    const html = await new Response(prelude).text();
    expect(html).toMatch(/>Shop<svg[^>]*aria-hidden="true"/);
  });
});

/** An async block, as a Button and an Image are, counting its runs. */
function lateBlock(renders: { count: number }): AnyBlockDefinition {
  return defineBlock<{ value: string }>({
    name: "test/late",
    version: 1,
    description: "Renders after a promise settles.",
    example: { props: { value: "late" } },
    defaultProps: { value: "" },
    render: async ({ props, className }) => {
      renders.count += 1;
      await Promise.resolve();
      return (
        <p className={className} data-testid="late">
          {props.value}
        </p>
      );
    },
  }) as AnyBlockDefinition;
}

const lateDocument: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [{ id: "a", type: "test/late", version: 1, props: { value: "In" } }],
};

describe("the editor's kept outputs, on a site with a style icon", () => {
  it("keeps an async block's output while the styles' icons stay the same", async () => {
    const renders = { count: 0 };
    const context = createStandaloneContext();
    const blocks = createBlockResolver([lateBlock(renders)]);
    const canvas = (icon?: string): ReactElement => (
      <PageRenderer
        document={lateDocument}
        blocks={blocks}
        context={context}
        siteStyles={site(icon)}
        nodeAttribute
      />
    );
    const { rerender } = await act(async () => render(canvas()));
    const drawn = screen.getByTestId("late");
    const before = renders.count;
    await act(async () => {
      rerender(canvas());
    });
    expect(screen.getByTestId("late")).toBe(drawn);
    expect(renders.count).toBe(before);
    // A style's icon changed: what the blocks are drawn with changed too.
    await act(async () => {
      rerender(canvas("lucide:map-pin"));
    });
    expect(renders.count).toBeGreaterThan(before);
  });
});
