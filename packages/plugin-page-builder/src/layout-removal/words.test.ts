/**
 * What the sets' guards say: a set is removed by the carry-over to each
 * page's own header and footer, never by a person, and a page write meeting
 * the fence is told why.
 *
 * @module layout-removal/words.test
 */
import { describe, expect, it } from "vitest";

import {
  defaultLayoutRefusal,
  LAYOUT_EDIT_DURING_REMOVAL,
  pageLayoutRefusal,
  REMOVE_LAYOUT_REFUSAL,
} from "./words";

describe("the refusal of the site default", () => {
  it("says one sentence for a delete, and its twin for an unpublish", () => {
    // Neither names "Make site default", which is gone with the set screens.
    expect(defaultLayoutRefusal("delete")).toBe(
      "This is the site default header & footer, so it can't be deleted. It is removed once every page has its own header and footer."
    );
    expect(defaultLayoutRefusal("unpublish")).toBe(
      "This is the site default header & footer, so it can't be unpublished. It is removed once every page has its own header and footer."
    );
  });
});

describe("what a write meeting the fence is told", () => {
  it("tells a Layout edit during a removal to try again shortly", () => {
    expect(LAYOUT_EDIT_DURING_REMOVAL).toBe(
      "This header & footer is being removed. Try again in a moment."
    );
  });

  it("tells a page choosing a Layout being removed to choose another", () => {
    expect(pageLayoutRefusal("removing")).toBe(
      "This header & footer is being removed, so pages can't choose it. Choose another header & footer."
    );
  });

  it("tells a page choosing a Layout Remove Layout unpublished when it can again", () => {
    expect(pageLayoutRefusal("unpublished")).toBe(
      "This header & footer was unpublished with Remove header & footer, so pages can't choose it until it is published again. Choose another header & footer."
    );
  });

  it("tells a page choosing a deleted Layout to choose another", () => {
    expect(pageLayoutRefusal("deleted")).toBe(
      "This header & footer was deleted, so pages can't choose it. Choose another header & footer."
    );
  });
});

describe("a set's own delete or unpublish", () => {
  it("says who removes a set, naming no screen that is gone", () => {
    expect(REMOVE_LAYOUT_REFUSAL).toBe(
      "Header & footer sets are removed once every page has its own header and footer, never one at a time."
    );
  });
});
