/**
 * Leave releases as the release runner leaves them, for the release specs.
 *
 * Why the database is written at all: no request puts a release in either
 * state on purpose. Scheduling a time already past runs the release there and
 * then; a release with a problem is refused a schedule; and Publish now runs a
 * pass of the runner, which runs any overdue release it finds. Overdue is a
 * scheduled release more than ten minutes past its time, and stopped is the
 * runner's `blocked`, so both are written to the release row directly.
 *
 * The guard rails, which are the point of keeping this in one place:
 * - it writes ONLY to the suite's own throwaway database, `e2e.db`, which the
 *   suite empties before every run (see `playwright.config.ts`);
 * - call it after every API write a spec makes, since a later Publish now
 *   would run an overdue release it left;
 * - each write must change exactly one row, and each release is then read
 *   back through the API and its state asserted, so a schema change fails
 *   here, loudly, instead of seeding something the list then misreads.
 *
 * A spec that can let the server stop a release does so instead: with
 * {@link emptyPostTitle} a post in a scheduled release lacks a required
 * value, and the next save of it is the event on which the server stops the
 * release itself, recording the stop and telling its owner.
 * `workflow-release-stopped` stops one the same way, through an edit that
 * withdraws an approval.
 *
 * @module e2e/tests/support/release-states
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect } from "@playwright/test";

import type { Requester } from "./releases-api";

/** The suite's own database, never the one `pnpm dev:app` uses. */
const E2E_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/playground/data/e2e.db"
);

/** How long ago an overdue release was due: well past the ten-minute grace. */
const OVERDUE_BY_MS = 60 * 60 * 1000;

export type RunnerOutcome = "overdue" | "stopped";

/**
 * Leave each release as the runner would, then confirm through the API that
 * the server reads it that way. Answers the instant every one of them was due,
 * so a spec can find the day the calendar places them on.
 */
export async function leaveReleasesAsTheRunnerWould(
  page: Requester,
  releases: ReadonlyArray<{ id: string; outcome: RunnerOutcome }>
): Promise<Date> {
  const dueAt = Math.floor((Date.now() - OVERDUE_BY_MS) / 1000);
  // The dev server holds the same file, and it, or a spec on another worker,
  // may be writing when this opens: wait for its lock, as the server's own adapter
  // does, rather than fail at once on `database is locked`. Set by pragma, not
  // the constructor's `timeout`, which Node 22 accepts only from 22.16.
  const db = new DatabaseSync(E2E_DB);
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    const update = db.prepare(
      "UPDATE nextly_releases SET state = ?, scheduled_at = ? WHERE id = ?"
    );
    for (const { id, outcome } of releases) {
      const { changes } = update.run(
        outcome === "stopped" ? "blocked" : "scheduled",
        dueAt,
        id
      );
      expect(changes, `release ${id} was not written`).toBe(1);
    }
  } finally {
    db.close();
  }

  for (const { id, outcome } of releases) {
    const response = await page.request.get(`/admin/api/releases/${id}`);
    expect(response.ok(), await response.text()).toBe(true);
    const release = (await response.json()) as {
      state?: string;
      scheduledAt?: string | null;
    };
    expect(release.state, `release ${id}`).toBe(
      outcome === "stopped" ? "blocked" : "scheduled"
    );
    expect(Date.parse(release.scheduledAt ?? ""), `release ${id}`).toBe(
      dueAt * 1000
    );
  }
  return new Date(dueAt * 1000);
}

/**
 * Empty a post's required title in the suite's database, so the post would
 * fail its publish, and answer how to put it back.
 *
 * Written, because no request can do it: every save is validated, so a
 * document missing a required value is met (a field made required after it
 * was written, or a row changed outside the admin) but never made through
 * the API. Only the value is written; whatever the server then does about it
 * (a release's checks, the early stop a later save sets off, a refused
 * schedule) is its own. Read back through the API, so a change to where the
 * title is stored fails here rather than seeding a post that still has one.
 *
 * The answer writes each language's title back as it was, for the spec's
 * `finally`: a post left without one would trip a later spec that lists,
 * publishes or scans posts.
 */
export async function emptyPostTitle(
  page: Requester,
  postId: string
): Promise<() => void> {
  const db = new DatabaseSync(E2E_DB);
  db.exec("PRAGMA busy_timeout = 5000");
  let kept: Array<{ locale: string; title: string | null }>;
  try {
    // The title is a per-language value, kept beside the post's row.
    kept = db
      .prepare(
        "SELECT _locale AS locale, title FROM dc_posts_locales WHERE _parent = ?"
      )
      .all(postId) as Array<{ locale: string; title: string | null }>;
    expect(kept.length, `post ${postId} has no title row`).toBeGreaterThan(0);
    db.prepare("UPDATE dc_posts_locales SET title = '' WHERE _parent = ?").run(
      postId
    );
  } finally {
    db.close();
  }
  // Made before the read-back, so a read-back that fails still puts the
  // title back rather than leaving the shared database without one.
  const restore = (): void => {
    const back = new DatabaseSync(E2E_DB);
    back.exec("PRAGMA busy_timeout = 5000");
    try {
      const write = back.prepare(
        "UPDATE dc_posts_locales SET title = ? WHERE _parent = ? AND _locale = ?"
      );
      for (const { locale, title } of kept) write.run(title, postId, locale);
    } finally {
      back.close();
    }
  };
  try {
    const response = await page.request.get(
      `/admin/api/collections/posts/entries/${postId}?status=all`
    );
    expect(response.ok(), await response.text()).toBe(true);
    // A detail read answers the entry itself; an envelope is unwrapped.
    type Read = { title?: unknown };
    const body = (await response.json()) as Read | { item: Read };
    const read = "item" in body ? body.item : body;
    expect(read.title ?? "", `post ${postId}`).toBe("");
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}
