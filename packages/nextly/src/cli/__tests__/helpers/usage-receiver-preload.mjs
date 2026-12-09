// Loaded with `--import` (through NODE_OPTIONS, so the process that sends at
// the exit loads it too) into a CLI run by the usage-data process tests:
// requests to Nextly's ingest address go to the test's own receiver instead,
// named by NEXTLY_TEST_USAGE_RECEIVER, or fail as with no network when it is
// `offline`. Nothing else the run fetches is touched.
const INGEST = "https://telemetry.nextlyhq.com";
const target = process.env.NEXTLY_TEST_USAGE_RECEIVER;
const realFetch = globalThis.fetch;

if (target) {
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== INGEST) return realFetch(input, init);
    if (target === "offline") {
      return Promise.reject(new TypeError("fetch failed"));
    }
    return realFetch(new URL(`${url.pathname}${url.search}`, target), init);
  };
}
