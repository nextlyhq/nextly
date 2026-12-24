/**
 * A site served by two instances sharing Nextly's cache handlers gives the
 * same freshness as one instance: a write through either instance, or made
 * outside any request (a job, the CLI, a script), is served by both within
 * the bound, while their reads stay cached in between.
 *
 * Each leg builds the fixture once and serves it twice, Cache Components off
 * and on. The first check is the control: a change made in the database with
 * no expiry is not served, so the reads are cached, and every later "fresh"
 * is the expiry reaching that instance rather than a read that was never
 * cached.
 *
 * A revalidate profile's stale mark is checked on a read cached for an hour
 * whose fill takes longer than any cached answer: after `"max"` through one
 * instance the other serves the old note, refreshes it in the background and
 * then serves the new one, and no read waits for the fill; after
 * `{ expire: 0 }` the first new answer is one that waited; and a short window
 * no read fell inside leaves a cold read on both.
 *
 * With Cache Components on, a `"use cache: remote"` read is cached too, with
 * the fixture's `next.config` naming only `cacheHandlers.default`, as Nextly's
 * guide does: under `next start` no host supplies a remote cache, and Nextly's
 * handler serves the remote kind.
 *
 * @module multi-instance/two-instances
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

import {
  loggedKind,
  noteOn,
  NOT_SHARED_KIND,
  PLUGIN_NOTE_ROUTE,
  servedWithin,
  useLeg,
} from "./checks";
import { REMOTE_FILL_KIND } from "./fixture/lib/remote-fill";
import {
  SWR_ALONE_READS,
  SWR_FILL_MS,
  SWR_NOTE_TAG,
  SWR_REMOTE_TAG,
  SWR_RENDER_KIND,
} from "./fixture/lib/swr-names";
import { WRITE_SECRET, type Instance, type Leg } from "./instances";

/** The route answering the token of the fixture's `"use cache: remote"` read. */
const REMOTE_READ_ROUTE = "/api/remote-read";

/**
 * How soon the other instance must serve a write. The handlers ask the
 * database about a tag at most every 5 s, so this is that interval with room
 * for a loaded runner; the requirement itself is one minute.
 */
const FRESH_WITHIN_MS = 15_000;

/**
 * How long after a write the control's entries are first read, and so
 * filled: the 5 s lookup interval with as much again to spare, so the gap
 * between the write's expiry and the fill outlasts any lookup's round trip.
 */
const FILL_AFTER_WRITE_MS = 11_000;

/** The route serving the note through the read cached for an hour. */
const SWR_ROUTE = "/api/swr-note";
/** The same through `"use cache: remote"`, with Cache Components on. */
const SWR_REMOTE_ROUTE = "/api/swr-note-remote";
/**
 * The immediate expiry and short window checks' own reads, each under its own
 * key and tag. On the read the `"max"` check marked, an entry may still be
 * stale when the next check starts: with Cache Components off, a refresh
 * stored after another one with no read between is dated a fill window back,
 * before the mark, so it is refreshed again on its next read, and a control
 * read would set off a refresh that picks up the change made in the database.
 */
const SWR_IMMEDIATE_ROUTE = "/api/swr-note-alone?read=immediate";
const SWR_WINDOW_ROUTE = "/api/swr-note-alone?read=window";

/**
 * The longest an answer served from the cache may take: well under the fill,
 * so an answer this slow or slower waited for one.
 */
const CACHED_ANSWER_MS = 1_000;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** `revalidateTag(tag, profile)` for each of `tags`, through `instance`. */
async function markTags(
  request: APIRequestContext,
  instance: Instance,
  tags: string[],
  profile: "max" | { expire: number }
): Promise<void> {
  const res = await request.post(`${instance.url}/api/swr-mark`, {
    headers: { "x-fixture-secret": WRITE_SECRET },
    data: { tags, profile },
  });
  expect(res.status(), `revalidateTag through ${instance.name}`).toBe(200);
}

/** An answer of a route, how long it took, and when it was asked for. */
interface TimedAnswer {
  value: string | null;
  ms: number;
  /** When it was asked for, to set beside the instance's log lines. */
  at: number;
}

/** One answer of `route` on `instance`, how long it took, and when it was asked for. */
async function timedNote(
  request: APIRequestContext,
  instance: Instance,
  route: string
): Promise<TimedAnswer> {
  const began = Date.now();
  const value = await noteOn(request, instance, route);
  return { value, ms: Date.now() - began, at: began };
}

/**
 * Reads `route` on `instance` every 250 ms until it answers `value`, within
 * the bound, and returns every answer it gave on the way, in order.
 */
async function answersUntil(
  request: APIRequestContext,
  instance: Instance,
  route: string,
  value: string
): Promise<TimedAnswer[]> {
  const answers: TimedAnswer[] = [];
  await expect
    .poll(
      async () => {
        const answer = await timedNote(request, instance, route);
        answers.push(answer);
        return answer.value;
      },
      {
        message: `instance ${instance.name} serves ${value} on ${route}`,
        timeout: FRESH_WITHIN_MS,
        intervals: [250],
      }
    )
    .toBe(value);
  return answers;
}

const LEGS: Leg[] = [
  {
    name: "cache-components-off",
    cacheComponents: false,
    sharedHandlers: true,
  },
  { name: "cache-components-on", cacheComponents: true, sharedHandlers: true },
];

for (const leg of LEGS) {
  test.describe(`two instances, ${leg.name}`, () => {
    const running = useLeg(leg);

    test("both instances serve the note from their cache: a change with no expiry is not served", async ({
      request,
    }) => {
      const { a, b } = running();
      expect(await noteOn(request, a)).toBe("v0");
      expect(await noteOn(request, b)).toBe("v0");
      running().writeOutsideRequest("unexpired", true);
      // Past the handlers' lookup interval, so an instance that would
      // re-read the database has had every chance to.
      await new Promise(resolve => setTimeout(resolve, 6_000));
      expect(await noteOn(request, a)).toBe("v0");
      expect(await noteOn(request, b)).toBe("v0");
    });

    test("a write through one instance is served by the other within the bound", async ({
      request,
    }, testInfo) => {
      const { a, b } = running();
      const since = Date.now();
      const res = await request.post(`${a.url}/api/note`, {
        headers: { "x-fixture-secret": WRITE_SECRET },
        data: { value: "through-a" },
      });
      expect(res.status()).toBe(200);
      expect(await noteOn(request, a)).toBe("through-a");
      const took = await servedWithin(
        request,
        b,
        "through-a",
        since,
        FRESH_WITHIN_MS
      );
      testInfo.annotations.push({
        type: "fresh on the other instance",
        description: `${String(took)} ms`,
      });
    });

    test("after a write both instances cache again: a later change with no expiry is not served", async ({
      request,
    }) => {
      const { a, b } = running();
      // A write of its own, then no reads until well past the lookup
      // interval, so each instance fills its entry long after the write's
      // expiry. An entry filled close to an expiry can be judged against it
      // again whenever a lookup's round trip is slower than that gap, and is
      // filled again with whatever the database then holds; filled this late,
      // no lookup is that slow. What is checked is that the writer caches
      // again, not how one early entry fares.
      const res = await request.post(`${a.url}/api/note`, {
        headers: { "x-fixture-secret": WRITE_SECRET },
        data: { value: "settled" },
      });
      expect(res.status()).toBe(200);
      await new Promise(resolve => setTimeout(resolve, FILL_AFTER_WRITE_MS));
      // An instance may answer its first read with the old value while it
      // fills, so each waits for the write.
      const since = Date.now();
      await Promise.all(
        [a, b].map(instance =>
          servedWithin(request, instance, "settled", since, FRESH_WITHIN_MS)
        )
      );
      // The writer included: an instance that kept re-reading the database
      // after its own write would serve this change, and look fresh for the
      // wrong reason in the check after.
      running().writeOutsideRequest("unexpired-after-write", true);
      await new Promise(resolve => setTimeout(resolve, 6_000));
      expect(await noteOn(request, a)).toBe("settled");
      expect(await noteOn(request, b)).toBe("settled");
    });

    test("a write outside any request is served by both instances within the bound", async ({
      request,
    }, testInfo) => {
      const { a, b } = running();
      // From when the write began, not when the writing process exited.
      const since = running().writeOutsideRequest("outside");
      // Both read at once, each held to the whole bound from the write.
      const [tookA, tookB] = await Promise.all(
        [a, b].map(instance =>
          servedWithin(request, instance, "outside", since, FRESH_WITHIN_MS)
        )
      );
      testInfo.annotations.push({
        type: "fresh after the write",
        description: `A ${String(tookA)} ms, B ${String(tookB)} ms`,
      });
    });

    test("a plugin's expiry through one instance is served by both, and nothing else expires its read", async ({
      request,
    }) => {
      const { a, b } = running();
      // Filled now, under the plugin's tag alone.
      const before = await noteOn(request, a, PLUGIN_NOTE_ROUTE);
      expect(await noteOn(request, b, PLUGIN_NOTE_ROUTE)).toBe(before);
      expect(before).not.toBe("plugin-data");
      running().writeOutsideRequest("plugin-data", true);
      // The control: with no expiry, past the lookup interval, both still
      // serve what they cached.
      await new Promise(resolve => setTimeout(resolve, 6_000));
      expect(await noteOn(request, a, PLUGIN_NOTE_ROUTE)).toBe(before);
      expect(await noteOn(request, b, PLUGIN_NOTE_ROUTE)).toBe(before);

      const since = Date.now();
      const res = await request.post(`${a.url}${PLUGIN_NOTE_ROUTE}`, {
        headers: { "x-fixture-secret": WRITE_SECRET },
      });
      expect(res.status()).toBe(200);
      await Promise.all(
        [a, b].map(instance =>
          servedWithin(
            request,
            instance,
            "plugin-data",
            since,
            FRESH_WITHIN_MS,
            250,
            PLUGIN_NOTE_ROUTE
          )
        )
      );
    });

    for (const [read, route, tag] of [
      ["use cache", SWR_ROUTE, SWR_NOTE_TAG],
      ["use cache: remote", SWR_REMOTE_ROUTE, SWR_REMOTE_TAG],
    ] as const) {
      test(`a "max" mark through one instance: the other serves the old note from a ${read} read while it refreshes, and no read waits`, async ({
        request,
      }) => {
        // `"use cache: remote"` exists only with Cache Components on.
        test.skip(
          read === "use cache: remote" && !leg.cacheComponents,
          "no remote reads with Cache Components off"
        );
        const { a, b } = running();
        const before = await noteOn(request, a, route);
        expect(await noteOn(request, b, route)).toBe(before);
        // The control: changed in the database with no expiry, past the
        // lookup interval, both still serve what they cached.
        const changed = read === "use cache" ? "swr-max" : "swr-remote";
        running().writeOutsideRequest(changed, true);
        await pause(6_000);
        expect(await noteOn(request, a, route)).toBe(before);
        expect(await noteOn(request, b, route)).toBe(before);

        const rendersBefore = loggedKind(b, SWR_RENDER_KIND);
        await markTags(request, a, [tag], "max");
        const answers = await answersUntil(request, b, route, changed);

        // Served stale while it refreshed: no answer waited for the fill,
        // which took longer than any of them, and it ran behind them. (A
        // read that began as the mark landed dates its refresh before the
        // mark, which is refreshed once more, also in the background.)
        // Every answer the poll saw, in order, so a failure says what each was.
        const seen = `answers on ${b.name}: ${JSON.stringify(answers)}`;
        expect(
          answers.filter(answer => answer.ms >= CACHED_ANSWER_MS),
          `answers that waited for a fill; ${seen}`
        ).toEqual([]);
        expect(answers.length, seen).toBeGreaterThan(1);
        expect(answers[0]?.value, seen).toBe(before);
        expect(
          loggedKind(b, SWR_RENDER_KIND) - rendersBefore
        ).toBeGreaterThanOrEqual(1);
      });
    }

    test("an immediate expiry through one instance is a read the other waits for, and nothing stale after it", async ({
      request,
    }) => {
      const { a, b } = running();
      const before = await noteOn(request, b, SWR_IMMEDIATE_ROUTE);
      running().writeOutsideRequest("swr-immediate", true);
      await pause(6_000);
      expect(await noteOn(request, b, SWR_IMMEDIATE_ROUTE)).toBe(before);

      await markTags(request, a, [SWR_ALONE_READS.immediate], { expire: 0 });
      const answers = await answersUntil(
        request,
        b,
        SWR_IMMEDIATE_ROUTE,
        "swr-immediate"
      );

      // Every answer before the first new one came from the cache before the
      // expiry reached this instance; the first new one waited for the fill.
      const first = answers.findIndex(
        answer => answer.value === "swr-immediate"
      );
      expect(
        answers[first]?.ms,
        `answers on ${b.name}: ${JSON.stringify(answers)}`
      ).toBeGreaterThanOrEqual(SWR_FILL_MS);
      expect(await noteOn(request, b, SWR_IMMEDIATE_ROUTE)).toBe(
        "swr-immediate"
      );
    });

    test("a short window no read fell inside leaves a cold read on both instances", async ({
      request,
    }) => {
      const { a, b } = running();
      const before = await noteOn(request, a, SWR_WINDOW_ROUTE);
      expect(await noteOn(request, b, SWR_WINDOW_ROUTE)).toBe(before);
      running().writeOutsideRequest("swr-window", true);

      await markTags(request, a, [SWR_ALONE_READS.window], { expire: 5 });
      // Past the window and a lookup interval, with no read of the note.
      await pause(5_000 + 6_000);

      for (const instance of [a, b]) {
        const answer = await timedNote(request, instance, SWR_WINDOW_ROUTE);
        expect(answer.value, `instance ${instance.name}`).toBe("swr-window");
        expect(answer.ms, `instance ${instance.name}`).toBeGreaterThanOrEqual(
          SWR_FILL_MS
        );
      }
    });

    test('a "use cache: remote" read is served from the cache on its second call, with only cacheHandlers.default set', async ({
      request,
    }) => {
      test.skip(
        !leg.cacheComponents,
        'no "use cache: remote" with Cache Components off'
      );
      const { a, b } = running();
      for (const instance of [a, b]) {
        const fillsBefore = loggedKind(instance, REMOTE_FILL_KIND);
        const first = await noteOn(request, instance, REMOTE_READ_ROUTE);
        const second = await noteOn(request, instance, REMOTE_READ_ROUTE);
        // Each fill makes a new token and logs a line: a second call served
        // from the cache gives the first token back and runs no fill.
        expect(second, `instance ${instance.name}`).toBe(first);
        expect(
          loggedKind(instance, REMOTE_FILL_KIND) - fillsBefore,
          `fills on instance ${instance.name}`
        ).toBe(1);
      }
    });

    test("neither instance warns that the cache handlers are not shared", () => {
      // Last, after every read above: an instance the shared handlers serve
      // gets no lifetime cap and says nothing about one.
      const { a, b } = running();
      expect(loggedKind(a, NOT_SHARED_KIND), "instance A").toBe(0);
      expect(loggedKind(b, NOT_SHARED_KIND), "instance B").toBe(0);
    });
  });
}
