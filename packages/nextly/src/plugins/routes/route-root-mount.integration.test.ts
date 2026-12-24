/**
 * A root-mounted plugin route answers its own path, and never core's.
 *
 * The registry keeps the two mounts in separate matching passes; this drives
 * the real catch-all to prove the passes are ASKED in the order that makes the
 * separation a guarantee. A reordering that consulted root routes before the
 * built-in router would leave every unit test green while letting a plugin
 * answer for `/collections`.
 *
 * @module plugins/routes/route-root-mount.integration
 */
import { afterEach, describe, expect, it } from "vitest";

import { createDynamicHandlers } from "../../routeHandler";
import { definePlugin } from "../plugin-context";
import type { TestNextly } from "../test-nextly";
import { createTestNextly } from "../test-nextly";

const PLUGIN = "@test/root-mount";
let handle: TestNextly | undefined;

/** Claims a path core serves AND one it does not, so both halves are driven. */
const rootPlugin = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    routes: [
      {
        method: "GET",
        path: "/newsletter-signup",
        mount: "root",
        public: true,
        handler: () => Response.json({ servedBy: "plugin" }),
      },
      {
        // A site root file, which `withNextly` rewrites to this handler.
        method: "GET",
        path: "/robots.txt",
        mount: "root",
        public: true,
        handler: () => new Response("User-agent: *\nAllow: /\n"),
      },
      {
        // A site's generated file, which `withNextly` forwards under `/_site/`.
        method: "GET",
        path: "/_site/:file",
        mount: "root",
        public: true,
        handler: (_req: Request, ctx: { params: Record<string, string> }) =>
          new Response(`/* ${ctx.params.file ?? ""} */`, {
            headers: { "content-type": "text/css" },
          }),
      },
      {
        method: "GET",
        path: "/collections",
        mount: "root",
        public: true,
        handler: () => Response.json({ servedBy: "plugin" }),
      },
    ],
  },
});

function get(segments: string[]): Promise<Response> {
  const handlers = createDynamicHandlers();
  return handlers.GET(
    new Request(`http://localhost/api/${segments.join("/")}`),
    { params: Promise.resolve({ params: segments }) }
  );
}

afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

describe("a root-mounted plugin route", () => {
  it("answers a path core does not serve", async () => {
    handle = await createTestNextly({ plugins: [rootPlugin] });
    const res = await get(["newsletter-signup"]);
    expect(await res.json()).toEqual({ servedBy: "plugin" });
  });

  it("answers a site root file, the address withNextly rewrites it to", async () => {
    handle = await createTestNextly({ plugins: [rootPlugin] });
    const res = await get(["robots.txt"]);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("User-agent: *\nAllow: /\n");
  });

  it("answers a site file under /_site/, the address withNextly forwards it to", async () => {
    handle = await createTestNextly({ plugins: [rootPlugin] });
    const res = await get(["_site", "fonts.abc123.css"]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/css");
    expect(await res.text()).toBe("/* fonts.abc123.css */");
  });

  it("does NOT answer a path core serves", async () => {
    handle = await createTestNextly({ plugins: [rootPlugin] });
    const res = await get(["collections"]);
    // Core's own answer, whatever it is. The plugin declared this path first
    // and still does not get it, because the built-in router is asked first.
    const body: unknown = await res.json().catch(() => null);
    expect(body).not.toEqual({ servedBy: "plugin" });
  });
});
