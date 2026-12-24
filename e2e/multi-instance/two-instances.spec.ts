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
 * With Cache Components on, a `"use cache: remote"` read is cached too, with
 * the fixture's `next.config` naming only `cacheHandlers.default`, as Nextly's
 * guide does: under `next start` no host supplies a remote cache, and Nextly's
 * handler serves the remote kind.
 *
 * @module multi-instance/two-instances
 */
import { expect, test } from "@playwright/test";

import {
  loggedKind,
  noteOn,
  NOT_SHARED_KIND,
  PLUGIN_NOTE_ROUTE,
  servedWithin,
  useLeg,
} from "./checks";
import { REMOTE_FILL_KIND } from "./fixture/lib/remote-fill";
import { WRITE_SECRET, type Leg } from "./instances";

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
