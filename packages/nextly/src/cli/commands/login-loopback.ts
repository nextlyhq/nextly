/**
 * The listener a browser sign-in finishes at: the site sends the person's
 * browser back to it with a one-use code, or with the person's denial.
 *
 * It binds `127.0.0.1` alone, on a port the system picks, so nothing on the
 * network can reach it, and it takes one answer: the first request to its
 * path carrying the state this sign-in made. A request with any other state
 * is answered and ignored, so a page that guesses the port cannot end the
 * sign-in or plant a code of its own. The browser is told in plain words
 * that it may close the tab; the code is never shown there.
 *
 * @module cli/commands/login-loopback
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** What the browser brought back. */
export type LoopbackAnswer =
  | { kind: "code"; code: string }
  | { kind: "denied" }
  | { kind: "timed-out" };

export interface LoopbackListener {
  /** Where the site is to send the browser back to. */
  redirectUri: string;
  /** The answer, once the browser brings it or the time runs out. */
  answer: Promise<LoopbackAnswer>;
  close(): Promise<void>;
}

/** The only address the listener binds. */
export const LOOPBACK_HOST = "127.0.0.1";

const CALLBACK_PATH = "/callback";

const PAGE = (heading: string, line: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${heading}</title></head>` +
  `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
  `<h1 style="font-size:1.25rem">${heading}</h1><p>${line}</p></body></html>`;

function closeServer(server: Server): Promise<void> {
  return new Promise(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

/**
 * Start listening for the browser's return. `state` is the value this
 * sign-in sent the site; `timeoutMs` is how long to wait for the person.
 */
export async function listenForRedirect(options: {
  state: string;
  timeoutMs: number;
}): Promise<LoopbackListener> {
  let settle: (answer: LoopbackAnswer) => void = () => {};
  const answer = new Promise<LoopbackAnswer>(resolve => {
    settle = resolve;
  });

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${LOOPBACK_HOST}`);
    const fromThisSignIn =
      request.method === "GET" &&
      url.pathname === CALLBACK_PATH &&
      url.searchParams.get("state") === options.state;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    if (!fromThisSignIn) {
      response.statusCode = 404;
      response.end(PAGE("Not found", "This address is not part of a sign-in."));
      return;
    }
    const code = url.searchParams.get("code");
    if (url.searchParams.get("error") === "access_denied" || !code) {
      response.end(
        PAGE(
          "Sign-in denied",
          "The command line was not signed in. You can close this tab."
        )
      );
      settle({ kind: "denied" });
      return;
    }
    response.end(
      PAGE(
        "Signed in",
        "Return to your terminal to finish. You can close this tab."
      )
    );
    settle({ kind: "code", code });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, LOOPBACK_HOST, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const timer = setTimeout(
    () => settle({ kind: "timed-out" }),
    options.timeoutMs
  );
  timer.unref();

  return {
    redirectUri: `http://${LOOPBACK_HOST}:${port}${CALLBACK_PATH}`,
    answer,
    async close() {
      clearTimeout(timer);
      await closeServer(server);
    },
  };
}
