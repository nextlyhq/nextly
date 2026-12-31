/**
 * An answer whose body is read in the async context that made it.
 *
 * A stream's `pull` runs in the context of whoever reads it, and the server
 * reads an answer once its route has returned: every store pinned around the
 * route has ended by then, so what a later part of the answer reads would find
 * no caller. Read through this, each part runs as the route itself did.
 *
 * @module auth/read-in-this-context
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { carryDatesFormatted } from "../shared/lib/dates-formatted";

/**
 * `response`, its body read in the context this is called in. One without a
 * body is answered as it is. The status, headers and cookies are kept, and a
 * reader that stops is told to the body as before.
 *
 * `ended` is called once the whole answer has been read, or its reader has
 * stopped, or reading it failed: at once where there is no body to read.
 */
export function readInThisContext(
  response: Response,
  ended: () => void = () => {}
): Response {
  if (response.body === null || response.bodyUsed) {
    ended();
    return response;
  }
  const here = AsyncLocalStorage.snapshot();
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      pull: controller =>
        here(async () => {
          try {
            const { done, value } = await reader.read();
            if (!done) {
              controller.enqueue(value);
              return;
            }
            controller.close();
          } catch (error) {
            ended();
            throw error;
          }
          ended();
        }),
      cancel: reason => {
        ended();
        return here(() => reader.cancel(reason));
      },
    },
    // Nothing is read ahead of the reader, so the answer's own pace is kept.
    { highWaterMark: 0 }
  );
  return carryDatesFormatted(
    response,
    new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  );
}
