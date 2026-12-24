/**
 * What only the development server answers: whether this is it, its reload
 * stream, and the widget previews read.
 */

import { ensureServicesInitialized } from "..";
import { getWidgetPreviews } from "../../api/widget-previews";
import { readAccessTokenCookie } from "../../auth/cookies/access-token-cookie";

/**
 * Whether THIS process is serving a development server, from the runtime
 * environment.
 *
 * The one comparison every dev-only wire in this file answers from: the
 * `/admin/api/dev-reload` route exists only while this is true, and the
 * workspace payload tells the client exactly the same thing, so the browser
 * can never be told the stream exists while the route would refuse it — the
 * two answers are the same answer by construction.
 *
 * It reads the RUNTIME value deliberately. The admin's browser bundle cannot
 * answer this for itself: its copy of `NODE_ENV` was folded into the dist at
 * package build time, which says where the library was built, never where the
 * host is running.
 */
export function isDevServerRuntime(): boolean {
  return process.env.NODE_ENV === "development";
}

/**
 * The widget preview read, for the dev server only.
 *
 * 🔴 Matched here, before the built-in router, and only while
 * `isDevServerRuntime()` holds: anywhere else the request falls through to
 * the router, which has no such route, so a production server answers it as
 * it answers any path it does not serve, and nothing in the answer says a
 * preview read exists. A gate inside a routed handler would answer a refusal
 * of its own, which a caller could tell apart from an unknown path.
 *
 * Services start only for a request that presents a credential, as for the
 * dashboard's other reads (`DIRECT_DISPATCH_SERVICES`): one with none is
 * refused by the read's own authentication without starting anything.
 */
export async function widgetPreviewsRead(req: Request): Promise<Response> {
  if (
    req.headers.get("authorization") !== null ||
    readAccessTokenCookie(req) !== null
  ) {
    await ensureServicesInitialized();
  }
  return getWidgetPreviews(req);
}

/** The development reload stream, for the dev server only. */
export async function devReloadStream(): Promise<Response> {
  const { subscribeDevReload } = await import(
    "../../runtime/dev-reload-broadcaster"
  );
  let unsub: (() => void) | undefined;
  const stream = new ReadableStream<string>({
    start(ctrl) {
      unsub = subscribeDevReload(ctrl);
      ctrl.enqueue(": keepalive\n\n");
    },
    cancel() {
      unsub?.();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
