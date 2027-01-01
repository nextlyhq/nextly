/**
 * What a stopped collection delete says of each collection, and the commands it names.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import { collectionDeleteFailure } from "../collection-delete-failure";
import {
  attemptedFilesOf,
  leftIncomplete,
  stoppedAtDropFile,
} from "../stopped-delete";

const SLUGS = ["notes", "posts", "tags"];
const FILE = "20270101_posts_delete.sql";
const stop = (at: number, partly: boolean, error: unknown = new Error("no")) =>
  stoppedAtDropFile({
    error,
    slugs: SLUGS,
    at,
    resolveFirst: partly ? FILE : undefined,
  });

describe("a delete stopped at a drop file", () => {
  it("leaves the collection whose file failed and those after it, for `nextly migrate`", () => {
    const { left, refusal } = stop(1, false);

    expect(left.map(({ slug, outcome }) => [slug, outcome])).toEqual([
      ["posts", "unfinished"],
      ["tags", "unfinished"],
    ]);
    for (const { message } of left) {
      expect(message).toContain("Run `nextly migrate` to finish.");
      expect(message).not.toContain("migrate:resolve");
    }
    expect(refusal.publicMessage).toMatch(/^"notes" is deleted\. "posts" is/);
  });

  it("names the drop file to run again where part of it ran, and that the next waits for it", () => {
    const [posts, tags] = stop(1, true).left;

    expect(posts.message).toContain(
      "Run `nextly migrate:resolve --failed-cleanup 20270101_posts_delete.sql` and then `nextly migrate`"
    );
    expect(tags.message).toContain('Once "posts" is settled, `nextly migrate`');
  });

  it("says nothing is deleted whole where the first file failed", () => {
    expect(stop(0, false).refusal.publicMessage).toMatch(
      /^"notes" is deleted, but its table is still there\./
    );
  });

  it("keeps the failure's own code and status, and its words out of the answer", () => {
    const own = NextlyError.conflict({ reason: "state", message: "Busy." });
    const { left, refusal } = stop(1, false, own);

    expect(refusal.code).toBe(own.code);
    expect(refusal.statusCode).toBe(own.statusCode);
    expect(left[0].code).toBe(String(own.code));
    expect(
      stop(1, false, new Error("secret")).refusal.publicMessage
    ).not.toContain("secret");
  });
});

describe("a delete that failed while its collections are still listed", () => {
  const failure = (dialect: "mysql" | "postgresql") =>
    collectionDeleteFailure(new Error("no"), SLUGS, {
      dialect,
      ddlStarted: true,
    });

  it("leaves each incomplete where MySQL kept part of it", () => {
    expect(
      leftIncomplete(failure("mysql"), SLUGS)?.map(each => each.outcome)
    ).toEqual(["incomplete", "incomplete", "incomplete"]);
  });

  it("is a failure of the whole where it was undone", () => {
    expect(leftIncomplete(failure("postgresql"), SLUGS)).toBeUndefined();
    expect(leftIncomplete(new Error("no"), SLUGS)).toBeUndefined();
  });
});

describe("the files a refused run names", () => {
  const refused = new NextlyError({
    code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
    publicMessage: "stops",
    logContext: { attempts: [{ filename: FILE, direction: "up" }] },
  });

  it("are read through the error a save's check wraps the refusal in", () => {
    const wrapped = new NextlyError({
      code: "NEXTLY_MIGRATION_HISTORY_REFUSED",
      publicMessage: "stops",
      cause: refused,
    });

    expect(attemptedFilesOf(wrapped)).toEqual([FILE]);
  });

  it("are not known of any other failure", () => {
    expect(attemptedFilesOf(new Error("no"))).toBeUndefined();
    expect(
      attemptedFilesOf(NextlyError.conflict({ reason: "state", message: "no" }))
    ).toBeUndefined();
  });
});
