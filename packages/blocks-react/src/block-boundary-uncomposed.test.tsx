/**
 * What the boundary does with a component instance nothing composed.
 *
 * Composition replaces every instance a page shows with the component's own
 * blocks, or marks the one it could not compose. An instance reaching the
 * boundary with neither happened is a fault upstream of it — and it used to
 * fall through to "no block is registered for this type", a hidden marker on a
 * published page and nothing anywhere else, so a component silently vanished
 * from live pages. It is named as a component that was not drawn, the editor
 * says why, and a render reports it once, with the block's id.
 */
import { COMPONENT_INSTANCE_TYPE } from "@nextlyhq/blocks-engine";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BlockBoundary } from "./block-boundary";
import type { PageContext } from "./context";
import { createBlockResolver } from "./resolver";

function context(): PageContext {
  return {
    entry: null,
    data: { find: () => Promise.resolve({ items: [], total: 0 }) },
    resolveMedia: () => Promise.resolve(null),
    resolveEntryPath: () => Promise.resolve(null),
  };
}

const standing = (id: string) =>
  ({
    id,
    type: COMPONENT_INSTANCE_TYPE,
    version: 1,
    props: { componentId: "badge" },
  }) as never;

function draw(id: string, editor = false): string {
  return renderToStaticMarkup(
    <BlockBoundary
      node={standing(id)}
      context={context()}
      blocks={createBlockResolver([])}
      classes={{}}
      {...(editor ? { nodeAttribute: true } : {})}
    />
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("a component instance nothing composed", () => {
  it("is named as a component, not as a block of no registered type", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const html = draw("uncomposed-a");

    expect(html).toContain('data-nx-block-placeholder="unresolved-component"');
    expect(html).not.toContain("unknown-block");
  });

  it("tells the editor why", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const html = draw("uncomposed-b", true);

    expect(html).toContain("This component was not composed where it stands");
  });

  it("is reported once per block, naming its id, on a published page", () => {
    vi.stubEnv("NODE_ENV", "production");
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    draw("uncomposed-c");
    draw("uncomposed-c");
    draw("uncomposed-d");

    const lines = error.mock.calls.map(call => String(call[0]));
    expect(lines.filter(line => line.includes("uncomposed-c"))).toHaveLength(1);
    expect(lines.filter(line => line.includes("uncomposed-d"))).toHaveLength(1);
  });
});
