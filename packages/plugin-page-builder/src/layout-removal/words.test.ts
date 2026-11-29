/**
 * The sentence a removal stopped by pages is told: the pages the remover may
 * read by title, the rest counted, and "at least" when the scan stopped short.
 *
 * @module layout-removal/words.test
 */
import { HEADER_FOOTER_WORDS } from "@nextlyhq/builder";
import { describe, expect, it } from "vitest";

import {
  defaultLayoutRefusal,
  LAYOUT_EDIT_DURING_REMOVAL,
  pageLayoutRefusal,
  pagesUseItRefusal,
  pickerRemovalNote,
  REMOVE_LAYOUT_REFUSAL,
  stillUsedAfterDelete,
} from "./words";

describe("the refusal of the site default", () => {
  it("says the glossary's sentence for a delete, and the same for an unpublish", () => {
    expect(defaultLayoutRefusal("delete")).toBe(
      HEADER_FOOTER_WORDS.defaultDeleteRefusal
    );
    expect(defaultLayoutRefusal("unpublish")).toBe(
      "This is the site default. Make another header & footer the default before unpublishing it."
    );
  });
});

describe("the refusal when pages use the Layout", () => {
  it("names the readable pages and counts the rest", () => {
    expect(
      pagesUseItRefusal({
        titles: ["Home", "About"],
        unreadable: 1,
        complete: true,
      })
    ).toBe(
      '3 pages use this header & footer: "Home", "About" and 1 you can\'t view. Choose another header & footer for them first.'
    );
  });

  it("reads as one page when there is one", () => {
    expect(
      pagesUseItRefusal({ titles: ["Home"], unreadable: 0, complete: true })
    ).toBe(
      '1 page uses this header & footer: "Home". Choose another header & footer for it first.'
    );
  });

  it("says 'at least' when the scan did not reach every page", () => {
    // The count found so far is a floor, not the total: pages past the budget
    // were never read.
    expect(
      pagesUseItRefusal({ titles: ["Home"], unreadable: 1, complete: false })
    ).toContain("At least 2 pages use this header & footer");
  });

  it("refuses an unfinished scan that found nothing, rather than reading it as none", () => {
    const told = pagesUseItRefusal({
      titles: [],
      unreadable: 0,
      complete: false,
    });
    expect(told).toContain("Not every page could be checked");
    expect(told).toContain("can't be removed yet");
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

describe("a Layout's own delete or unpublish", () => {
  it("names the action and where it is, in words the API can carry too", () => {
    expect(REMOVE_LAYOUT_REFUSAL).toBe(
      "Use Remove header & footer… on its own screen to take it down safely."
    );
  });
});

describe("the picker's note on a Layout behind the fence", () => {
  it("is short, beside the Layout's own name", () => {
    expect(pickerRemovalNote("removing")).toBe("Being removed");
    expect(pickerRemovalNote("unpublished")).toBe(
      "Unpublished. Publish it again to choose it."
    );
    expect(pickerRemovalNote("deleted")).toBe("Deleted");
  });
});

describe("a delete that a page published meanwhile still names", () => {
  it("names the page and says what it shows", () => {
    expect(stillUsedAfterDelete({ titles: ["Home"], unreadable: 0 })).toBe(
      "Home still uses this header & footer. It shows the site default until it is published with another header & footer."
    );
  });

  it("speaks of several pages, and counts those the author can't view", () => {
    expect(
      stillUsedAfterDelete({ titles: ["Home", "About"], unreadable: 1 })
    ).toBe(
      "Home, About and 1 page you can't view still use this header & footer. They show the site default until they are published with another header & footer."
    );
  });
});
