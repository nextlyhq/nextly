/**
 * The page labels a copied install command can carry (`--from <label>`):
 * the fixed list, exported from the package for the website to test its
 * copy buttons against, the same list the usage-data catalog sends, and the
 * rule that keeps a listed label and makes anything else `other`.
 */
import { PAGE_LABELS as CATALOG_PAGE_LABELS } from "@nextlyhq/telemetry";
import { describe, expect, it } from "vitest";

import * as installer from "../index";
import { PAGE_LABELS, pageLabelOf, withoutPageLabel } from "../page-labels";

describe("the page-label list", () => {
  it("is exactly the first list: seven pages, in order", () => {
    expect(PAGE_LABELS).toEqual([
      "home",
      "quickstart",
      "installation",
      "docs",
      "blog",
      "llms",
      "readme",
    ]);
  });

  it("is the usage-data catalog's list without its two fallbacks", () => {
    expect([...PAGE_LABELS, "other", "none"]).toEqual([...CATALOG_PAGE_LABELS]);
  });

  it("is exported from the package root, with the rule, for the website", () => {
    expect(installer.PAGE_LABELS).toBe(PAGE_LABELS);
    expect(installer.pageLabelOf).toBe(pageLabelOf);
  });

  it("cannot be changed by whoever imports it", () => {
    expect(Object.isFrozen(PAGE_LABELS)).toBe(true);
  });
});

describe("the label kept for a value given", () => {
  it("keeps every listed label", () => {
    for (const label of PAGE_LABELS) expect(pageLabelOf(label)).toBe(label);
  });

  it("reads a listed label whatever its case or surrounding spaces", () => {
    expect(pageLabelOf("QuickStart")).toBe("quickstart");
    expect(pageLabelOf("  docs\t")).toBe("docs");
  });

  it("is none when no label was given", () => {
    expect(pageLabelOf(undefined)).toBe("none");
    expect(pageLabelOf("")).toBe("none");
    expect(pageLabelOf("   ")).toBe("none");
  });

  it("is other for anything not on the list", () => {
    for (const value of [
      "pricing",
      "someone@example.com",
      "https://nextlyhq.com/docs/quickstart",
      "quickstart?ref=abc",
      "quick start",
      "docs\u0000",
      "\u001b[31mdocs",
      "d​ocs",
      "q".repeat(10_000),
      "other",
      "none",
      "__proto__",
      "constructor",
    ]) {
      expect(pageLabelOf(value), JSON.stringify(value.slice(0, 40))).toBe(
        "other"
      );
    }
  });
});

describe("the command as shown", () => {
  it("leaves out --from and its value, in either spelling", () => {
    expect(
      withoutPageLabel(["my-site", "--from", "quickstart", "--yes"])
    ).toEqual(["my-site", "--yes"]);
    expect(withoutPageLabel(["--from=someone@example.com", "my-site"])).toEqual(
      ["my-site"]
    );
    expect(
      withoutPageLabel(["--from", "a", "-y", "--from", "b", "--json"])
    ).toEqual(["-y", "--json"]);
  });

  it("takes the next argument as the value even when it starts with a dash, as the parser does", () => {
    expect(withoutPageLabel(["--from", "--yes", "my-site"])).toEqual([
      "my-site",
    ]);
  });

  it("drops a --from given no value, and keeps everything after --", () => {
    expect(withoutPageLabel(["my-site", "--from"])).toEqual(["my-site"]);
    expect(withoutPageLabel(["--yes", "--", "--from", "x"])).toEqual([
      "--yes",
      "--",
      "--from",
      "x",
    ]);
  });

  it("keeps flags that only start with the same letters", () => {
    expect(withoutPageLabel(["--fromage", "x", "--from-x=y"])).toEqual([
      "--fromage",
      "x",
      "--from-x=y",
    ]);
  });
});
