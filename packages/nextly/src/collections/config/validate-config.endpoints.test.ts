/**
 * A collection that sets `endpoints` is refused where its config is judged:
 * no route serves them, so a collection that kept them would start with its
 * handlers, and any checks they held, quietly missing.
 *
 * The refusal is judged on the value, whatever it is, so an empty list is
 * refused as firmly as a list of handlers; only a collection that does not
 * set the option is judged as before.
 */
import { describe, expect, it } from "vitest";

import { text } from "../fields/helpers";

import type { CollectionConfig } from "./define-collection";
import {
  ENDPOINTS_DOCS,
  endpointsRefusal,
  validateCollectionConfig,
} from "./validate-config";

/** The collection's errors when `endpoints` is set to `value`, or not set at all. */
function errorsWith(endpoints?: { value: unknown }) {
  const config: Record<string, unknown> = {
    slug: "posts",
    fields: [text({ name: "title" })],
  };
  if (endpoints !== undefined) config.endpoints = endpoints.value;
  return validateCollectionConfig(config as unknown as CollectionConfig).errors;
}

const handler = {
  path: "/publish",
  method: "post",
  handler: () => Response.json({ ok: true }),
};

describe("validateCollectionConfig: endpoints", () => {
  it("refuses a list of one handler, naming the collection", () => {
    expect(errorsWith({ value: [handler] })).toEqual([
      {
        path: "endpoints",
        code: "ENDPOINTS_NOT_SERVED",
        message: endpointsRefusal("posts"),
      },
    ]);
  });

  it("refuses an empty list, and any other value", () => {
    for (const value of [[], null, {}, "nothing"]) {
      expect(errorsWith({ value }).map(error => error.code)).toEqual([
        "ENDPOINTS_NOT_SERVED",
      ]);
    }
  });

  it("says nothing serves them, and points to a route handler with the Direct API and the docs", () => {
    const message = endpointsRefusal("posts");
    expect(message).toContain('Collection "posts"');
    expect(message).toContain("no route serves");
    expect(message).toContain("Next.js route handler");
    expect(message).toContain("Direct API");
    expect(message).toContain(ENDPOINTS_DOCS);
    expect(ENDPOINTS_DOCS).toBe(
      "https://nextlyhq.com/docs/configuration/collections#endpoints"
    );
  });

  it("judges a collection that does not set the option as before", () => {
    expect(errorsWith()).toEqual([]);
    expect(errorsWith({ value: undefined })).toEqual([]);
  });
});
