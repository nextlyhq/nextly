/**
 * The site as Next.js serves it, for the tests that ask it for a page's
 * plain-text copy: the Proxy as the app wires it, on the Nextly the test
 * started, with every page answered by `page`, and a rewrite followed to the
 * API route it names, as Next.js follows one. A copy at its `.md` address is
 * answered by the plugin's route behind such a rewrite, so a test asking the
 * Proxy alone would see only the rewrite.
 */
import type { SanitizedNextlyConfig } from "nextly";
import { createDynamicHandlers, createNextlyProxy } from "nextly/runtime";
import { vi } from "vitest";

import { API_MOUNT } from "../../api-mount";
import { RENDERING_HEADER } from "../rendered-fetch";

/** The header Next.js's own `NextResponse.rewrite` names the address in. */
const REWRITE_HEADER = "x-middleware-rewrite";

/** What the site serves `request` with, as a visitor asking it gets it. */
export type ServeSite = (request: Request) => Promise<Response | undefined>;

/** Every page of the site, as these tests' sites answer one. */
const thePage = (): Response => new Response("the page", { status: 200 });

/** The API route `target`, an address under the Nextly handler, answers. */
function apiAnswer(request: Request, target: URL): Promise<Response> {
  const params = target.pathname
    .slice(API_MOUNT.length)
    .split("/")
    .filter(Boolean);
  return createDynamicHandlers().GET(
    new Request(target, { method: request.method, headers: request.headers }),
    { params: Promise.resolve({ params }) }
  );
}

/**
 * The site, as `serve`: the Proxy's answer, a rewrite's followed to its
 * route, or `undefined` where the Proxy lets the request through untouched
 * (Next.js then serves the page, which a test reads as nothing answered).
 */
export function servedSite(page: () => Response = thePage): ServeSite {
  const proxy = createNextlyProxy({} as SanitizedNextlyConfig, {
    start: async () => undefined,
    next: () => () => page(),
    rewrite: () => url =>
      new Response(null, { headers: { [REWRITE_HEADER]: url.href } }),
  });
  return async request => {
    const answered = await proxy(request);
    const rewrite = answered?.headers.get(REWRITE_HEADER);
    if (rewrite === null || rewrite === undefined) return answered;
    return apiAnswer(request, new URL(rewrite));
  };
}

/**
 * Answer every fetch the plugin makes of the page at a copy's address
 * (`RENDERING_HEADER`), on `origin`, as the site serves it, through `serve`,
 * with `page` where the Proxy lets the request through; any other fetch is
 * refused, as no test reaches the network. Each fetch is recorded.
 */
export function siteAnswersFetches(
  origin: string,
  serve: ServeSite,
  page: () => Response = thePage
): { url: string; headers: Headers }[] {
  const asked: { url: string; headers: Headers }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    asked.push({ url, headers });
    if (new URL(url).origin !== origin || !headers.has(RENDERING_HEADER)) {
      throw new TypeError(`fetch failed: ${url} is not the site's page`);
    }
    return (
      (await serve(
        new Request(url, { method: init?.method ?? "GET", headers })
      )) ?? page()
    );
  });
  return asked;
}
