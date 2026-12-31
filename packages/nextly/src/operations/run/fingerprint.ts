/**
 * The fingerprint of what a run would do: a digest of the operation, its
 * version, the input, the target as the plan read it, and the plan's steps and
 * what it would set off. A run bound to a plan goes ahead only while a fresh
 * plan's fingerprint is the same, so an edit to the target, or a change in
 * what the run would set off (more webhooks, more emails), between the plan
 * and the run stops it.
 *
 * The digest is over a written form of its own rather than JSON: JSON keeps
 * the order keys were added in, writes a Date as the text of its time and
 * cannot write a bigint, so two reads of an unchanged row could differ, and
 * two different values could read the same. Here keys are sorted, and every
 * kind of value is marked by its first character, so a Date, a bigint and
 * bytes each stay apart from text that spells the same.
 *
 * It only has to be stable for one database between a plan and its run: the
 * same driver reads the same row the same way twice.
 *
 * @module operations/run/fingerprint
 * @experimental
 */
import { createHash } from "node:crypto";

import { NextlyError } from "../../errors/nextly-error";
import type { OperationPlanVersion, OperationTrigger } from "../definition";

/** What a fingerprint is taken over. */
export interface FingerprintParts {
  readonly operationId: string;
  readonly version: number;
  readonly input: unknown;
  readonly target: Readonly<Record<string, unknown>>;
  readonly steps: readonly string[];
  readonly triggers: readonly OperationTrigger[];
  /** The entry the run writes, and the version the plan read of it. */
  readonly entry?: OperationPlanVersion;
}

/**
 * A value that has no stable written form, refused rather than left out: a
 * value left out of the digest is one whose change would go unseen.
 */
function unwritable(what: string, path: string): never {
  throw NextlyError.invalidInput({
    message: `The plan's fingerprint can't be taken: ${path} holds ${what}, which has no stable written form.`,
    logContext: { path, what },
  });
}

/** Whether `value` was written as an object literal, or made with no prototype. */
function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * `value` written so that equal values are equal text and different ones are
 * not. `open` holds the objects being written, so one that holds itself is
 * refused instead of looping.
 */
function written(value: unknown, path: string, open: Set<object>): string {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "t" : "f";
    case "number":
      if (!Number.isFinite(value)) unwritable(String(value), path);
      // -0 is 0: no stored number tells them apart.
      return `#${Object.is(value, -0) ? 0 : value}`;
    case "bigint":
      return `b${value.toString()}`;
    case "object":
      return value === null ? "n" : writtenObject(value, path, open);
    default:
      return unwritable(`a ${typeof value}`, path);
  }
}

/** An object's written form: a Date, bytes, a list, or a plain object's sorted keys. */
function writtenObject(value: object, path: string, open: Set<object>): string {
  if (value instanceof Date) {
    const time = value.getTime();
    if (Number.isNaN(time)) unwritable("an invalid Date", path);
    return `d${value.toISOString()}`;
  }
  if (value instanceof Uint8Array) {
    return `x${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex")}`;
  }
  if (!Array.isArray(value) && !isPlainObject(value)) {
    return unwritable(`a ${value.constructor?.name ?? "class instance"}`, path);
  }
  if (open.has(value)) unwritable("itself", path);
  open.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${Array.from(value, (item: unknown, index) => written(item, `${path}[${index}]`, open)).join(",")}]`;
    }
    const fields = value as Record<string, unknown>;
    // Sorted by code unit, so one set of keys has one order. A key whose
    // value is undefined is not stored, so it is not part of what a run
    // would change.
    const keys = Object.keys(fields)
      .filter(key => fields[key] !== undefined)
      .sort();
    const pairs = keys.map(
      key =>
        `${JSON.stringify(key)}:${written(fields[key], `${path}.${key}`, open)}`
    );
    return `{${pairs.join(",")}}`;
  } finally {
    open.delete(value);
  }
}

/**
 * `sha256:<hex>` over `parts`.
 *
 * @throws NextlyError (`INVALID_INPUT`) when the input or the target holds a
 * value with no stable written form: a function, a symbol, a number that is
 * not finite, an invalid Date, an instance of a class other than Date or
 * bytes, or an object that holds itself.
 */
export function fingerprintOf(parts: FingerprintParts): string {
  const text = written(
    {
      operationId: parts.operationId,
      version: parts.version,
      input: parts.input,
      target: parts.target,
      steps: parts.steps,
      triggers: parts.triggers,
      entry: parts.entry,
    },
    "plan",
    new Set()
  );
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}
