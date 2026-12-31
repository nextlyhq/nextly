// Loaded with `--import` (through NODE_OPTIONS, so the process that sends at
// the exit loads it too, and so does every process a server starts) into a
// run that must not reach Nextly's ingest address. Only requests to that
// address are touched; nothing else the run fetches is.
//
// - NEXTLY_TEST_USAGE_RECEIVER names where they go instead: the test's own
//   receiver, or `offline`, which fails them as with no network.
// - Otherwise NEXTLY_TEST_USAGE_STRAYS names a file: each request is written
//   to it as one line (its path and the events it carried, never a property)
//   and fails as with no network, so it never leaves the machine and the
//   lane that set the file can fail on it. Imported in-process too, by a
//   lane's own setup.
import { appendFileSync } from "node:fs";

const INGEST = "https://telemetry.nextlyhq.com";
const target = process.env.NEXTLY_TEST_USAGE_RECEIVER;
const strays = process.env.NEXTLY_TEST_USAGE_STRAYS;
const realFetch = globalThis.fetch;

/** The events a batch body names, or none where it is not one. */
function eventsOf(body) {
  try {
    const parsed = JSON.parse(String(body));
    return Array.isArray(parsed?.batch)
      ? parsed.batch.map(event => String(event?.event))
      : [];
  } catch {
    return [];
  }
}

if (target || strays) {
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== INGEST) return realFetch(input, init);
    if (target === "offline") {
      return Promise.reject(new TypeError("fetch failed"));
    }
    if (target) {
      return realFetch(new URL(`${url.pathname}${url.search}`, target), init);
    }
    appendFileSync(
      strays,
      `${JSON.stringify({ pid: process.pid, path: url.pathname, events: eventsOf(init?.body) })}\n`
    );
    return Promise.reject(new TypeError("fetch failed"));
  };
}
