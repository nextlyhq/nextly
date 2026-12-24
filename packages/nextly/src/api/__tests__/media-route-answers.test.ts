/**
 * The media routes' answers, held to the ones recorded before they became rows of the REST
 * operations table: which route each method and path names (with the ids it reads from the
 * path), the permission the gated mount asks for it, and whether the public mount serves it.
 *
 * The walk asks every method of every path of up to three segments built from the words the
 * media routes use and three stand-ins (a word no route spells, a number, and `constructor`,
 * which a lookup by plain object would answer), and a stored file's address several segments
 * deep. Only the requests that name a route are recorded; every other one must name none, so a
 * route answered where none was is a difference too.
 *
 * What separates a correct move from a plausible broken one: a path read as another route or with
 * another id, a near miss answered, a route asking for another permission on the gated mount, or
 * served on the public mount where it was not (or no longer served where it was).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  MEDIA_ACTION_BY_ROUTE,
  parseMediaRoute,
  READ_ROUTE_TYPES,
} from "../media-handlers";

/** The recorded answers; `NEXTLY_RECORD_MEDIA_ANSWERS=1` records them from the routes as they are. */
const FIXTURE = join(__dirname, "fixtures", "media-route-answers.json");

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

/** Every literal segment the media routes test for, and three stand-ins for a value. */
const WORDS = [
  "bulk",
  "contents",
  "copy",
  "counts",
  "deletions",
  "file",
  "folders",
  "move",
  "raw",
  "replace",
  "root",
  "undo",
  "usage",
  "x",
  "7",
  "constructor",
];

/** Every path of up to three of the words, and stored files' addresses deeper than that. */
function walkedPaths(): string[][] {
  const paths: string[][] = [[]];
  for (const a of WORDS) {
    paths.push([a]);
    for (const b of WORDS) {
      paths.push([a, b]);
      for (const c of WORDS) paths.push([a, b, c]);
    }
  }
  paths.push(["file", "uploads", "2026", "12", "photo.jpg"]);
  paths.push(["file", "uploads", "a b", "c%d.png"]);
  paths.push(["folders", "root", "contents", "x"]);
  paths.push(["x", "copy", "320", "x"]);
  return paths;
}

interface MediaAnswer {
  method: string;
  path: string[];
  route: Record<string, unknown>;
  /** The permission on `media` the gated mount asks, if any. */
  action: string | null;
  /** Whether the public, reads-only mount serves the route. */
  publicMount: boolean;
}

function answersNow(): { answers: MediaAnswer[]; asked: number } {
  const answers: MediaAnswer[] = [];
  let asked = 0;
  for (const method of METHODS) {
    for (const path of walkedPaths()) {
      asked += 1;
      const route = parseMediaRoute(path, method);
      if (route.type === "not-found") continue;
      answers.push({
        method,
        path,
        route: { ...route },
        action: MEDIA_ACTION_BY_ROUTE[route.type] ?? null,
        publicMount: READ_ROUTE_TYPES.has(route.type),
      });
    }
  }
  return { answers, asked };
}

describe("the media routes' answers", () => {
  if (process.env.NEXTLY_RECORD_MEDIA_ANSWERS === "1") {
    it("records them", () => {
      const { answers } = answersNow();
      writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 1)}\n`);
      expect(answers.length).toBeGreaterThan(0);
    });
    return;
  }

  it("are the recorded ones, request by request, and every other request names no route", () => {
    const recorded = JSON.parse(readFileSync(FIXTURE, "utf8")) as MediaAnswer[];
    const { answers, asked } = answersNow();
    const key = (answer: MediaAnswer) =>
      `${answer.method} /${answer.path.join("/")}`;
    const nowByKey = new Map(answers.map(answer => [key(answer), answer]));
    const recordedKeys = new Set(recorded.map(key));
    expect({
      missing: recorded.filter(answer => !nowByKey.has(key(answer))).map(key),
      added: answers.filter(answer => !recordedKeys.has(key(answer))).map(key),
      changed: recorded
        .filter(
          answer =>
            nowByKey.has(key(answer)) &&
            JSON.stringify(nowByKey.get(key(answer))) !== JSON.stringify(answer)
        )
        .map(key),
    }).toEqual({ missing: [], added: [], changed: [] });
    // The walk asked far more than it found: most of what it asks names no route.
    expect(asked).toBeGreaterThan(20 * recorded.length);
  });

  it("recorded every media route", () => {
    // A record of a walk that reached no route would agree with routes that answer nothing.
    const recorded = JSON.parse(readFileSync(FIXTURE, "utf8")) as MediaAnswer[];
    const types = new Set(recorded.map(answer => answer.route.type));
    expect(types.size).toBe(22);
  });
});
