import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";

import { operatorMessage } from "../../cli/errors/messages";
import { describeError } from "../describe-error";
import {
  failureText,
  stackWithoutQueryValues,
  withoutQueryValues,
} from "../failure-text";
import { NextlyError } from "../nextly-error";

const SQL = 'update "pages" set "title" = ? where "id" = ?';
const REASON = "UNIQUE constraint failed: pages.title";
const failed = (values: unknown[] = ["a value", "id-1"]) =>
  new DrizzleQueryError(SQL, values, new Error(REASON));

describe("withoutQueryValues", () => {
  it("keeps the statement and leaves out its values", () => {
    expect(withoutQueryValues(failed().message)).toBe(`Failed query: ${SQL}`);
  });

  it("does so behind other words", () => {
    expect(withoutQueryValues(`The save stopped: ${failed().message}`)).toBe(
      `The save stopped: Failed query: ${SQL}`
    );
  });

  it("leaves out values that hold line breaks, and values that hold these very words", () => {
    const text = failed([
      "line one\nline two\n    at a line like a frame",
      "Failed query: x\nparams: y",
    ]).message;
    expect(withoutQueryValues(text)).toBe(`Failed query: ${SQL}`);
  });

  it.each([
    "The report has bad params: size, colour",
    "Two lines\nparams: size, colour",
    "Failed query: no statement here",
    "\nparams: first\nFailed query: a statement with no values after it",
    "",
  ])("keeps any other text as it is: %j", text => {
    expect(withoutQueryValues(text)).toBe(text);
  });
});

describe("a value in the database's own words", () => {
  const long = "x".repeat(500);
  it.each([
    [
      "Key (email)=(ana@example.com) already exists.",
      "Key (email)=([values left out]) already exists.",
    ],
    [
      "Key (a, b)=(1, ) already exists) already exists.",
      "Key (a, b)=([values left out]) already exists.",
    ],
    [
      "Failing row contains (id-1, words, null).",
      "Failing row contains ([values left out]",
    ],
    [
      "Duplicate entry 'O'Brien' for key 'users.email'",
      "Duplicate entry '[values left out]' for key 'users.email'",
    ],
    [
      `invalid input syntax for type integer: "${long}"`,
      `invalid input syntax for type integer: "${"x".repeat(100)}…"`,
    ],
    [
      `Incorrect integer value: '${long}' for column 'place' at row 1`,
      `Incorrect integer value: '${"x".repeat(100)}…' for column 'place' at row 1`,
    ],
  ])("%s", (said, kept) => {
    expect(withoutQueryValues(said)).toBe(kept);
    expect(withoutQueryValues(kept)).toBe(kept);
  });

  it("keeps what a text goes on with after a short value, and after one shortened before", () => {
    const short =
      'invalid input syntax for type uuid: "abc" | context: {"id":"1"}';
    expect(withoutQueryValues(short)).toBe(short);
    const shortened = `Not recorded (invalid input syntax for type uuid: "${"x".repeat(100)}…"). It is tried again: "soon".`;
    expect(withoutQueryValues(shortened)).toBe(shortened);
  });

  it.each([
    [
      'invalid input syntax for type integer: "',
      `(see "a"). ${"y".repeat(150)}words of the page"`,
    ],
    [
      'Token "',
      `a" is invalid ${"y".repeat(150)}words of the page" is invalid`,
    ],
    [
      "Incorrect integer value: '",
      `a' for column ${"y".repeat(150)}words of the page' for column 'id'`,
    ],
    [
      'invalid input syntax for type uuid: "',
      `${"x".repeat(150)}" | context: {"id":"1"}`,
    ],
  ])(
    "keeps 100 characters of a text whose value may end at several places: %s",
    (before, rest) => {
      const kept = withoutQueryValues(before + rest);
      expect(kept).toBe(
        `${before}${rest.slice(0, 100)}… [the rest is left out]`
      );
      expect(withoutQueryValues(kept)).toBe(kept);
    }
  );

  it("takes the message's own end where the error is at hand, whatever quotes the value holds", () => {
    const value = `{"a":"b"), "c":"${long}"}`;
    const own = Object.assign(
      new Error(`invalid input syntax for type integer: "${value}"`),
      { code: "22P02", severity: "ERROR" }
    );
    const text = failureText(
      new Error(`Stopped: ${own.message}`, { cause: own })
    );
    expect(text).toBe(
      `Stopped: invalid input syntax for type integer: "${value.slice(0, 100)}…"`
    );
  });

  it.each([
    'invalid input syntax for type integer: "abc"',
    "Incorrect integer value: 'abc' for column 'place' at row 1",
    'duplicate key value violates unique constraint "users_email_key"',
    "La clé « (email)=(ana@example.com) » existe déjà.",
    "The key (blue) fits no lock",
  ])("is kept where it is the reason, or in no known form: %s", said => {
    expect(withoutQueryValues(said)).toBe(said);
  });
});

describe("stackWithoutQueryValues", () => {
  it("keeps the frames after a message it takes the values out of", () => {
    const stack = stackWithoutQueryValues(failed(["one\n    at two", 3]));
    expect(stack).toContain(`Failed query: ${SQL}\n    at `);
    expect(stack).toContain("failure-text.test");
    expect(stack).not.toContain("one");
  });

  it("cuts a stack that no longer holds the message", () => {
    const error = failed();
    // Read once, so it is written down with the message it had.
    expect(error.stack).toContain("a value");
    error.message = "renamed";
    expect(stackWithoutQueryValues(error)).toMatch(/Failed query: .*\?$/);
  });
});

describe("failureText", () => {
  it("adds the database's reason to a statement whose values it leaves out", () => {
    expect(failureText(failed())).toBe(
      `Failed query: ${SQL}\nreason: ${REASON}`
    );
  });

  it("says it of an error that copied the message into its own", () => {
    const wrapped = new Error(`Not stored: ${failed().message}`, {
      cause: failed(),
    });
    expect(failureText(wrapped)).toBe(
      `Not stored: Failed query: ${SQL}\nreason: ${REASON}`
    );
  });

  it("is a message of any other form as it is, and a thrown value's text", () => {
    const own = "The feed answered with params: a, b";
    expect(failureText(new Error(own, { cause: new Error("why") }))).toBe(own);
    expect(failureText("thrown text")).toBe("thrown text");
  });
});

describe("a code", () => {
  it("counts only on an error a database's driver made", () => {
    const declined = Object.assign(new Error("Card declined"), { code: 1292 });
    expect(failureText(declined)).toBe("Card declined");
  });
});

describe("the descriptions built from it", () => {
  it("describeError reads a cause that is a plain object before it is written as JSON", () => {
    const said = describeError(
      new Error("Not stored", { cause: { message: failed().message } })
    );
    expect(said).toContain("Failed query: update");
    expect(said).not.toContain("a value");
  });

  it("describeError names the statement and the reason", () => {
    expect(describeError(failed())).toBe(
      `Failed query: ${SQL} | cause: ${REASON}`
    );
  });

  it("the command line's message names the statement and the reason", () => {
    expect(operatorMessage(failed())).toBe(`Failed query: ${SQL} ${REASON}`);
  });

  it("an error's log form keeps the statement in its cause and the cause's stack", () => {
    const json = JSON.stringify(
      NextlyError.internal({ cause: failed() }).toLogJSON("req-1")
    );
    expect(json).toContain("Failed query: update");
    expect(json).toContain("failure-text.test");
    expect(json).not.toContain("a value");
  });
});
