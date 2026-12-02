import { describe, expect, it } from "vitest";

import { siteHomePageOption } from "./option";

describe("the siteHomePage option", () => {
  it("defaults to the site's pages", () => {
    expect(siteHomePageOption(undefined)).toBe("pages");
  });

  it("takes either value as given", () => {
    expect(siteHomePageOption("pages")).toBe("pages");
    expect(siteHomePageOption("code")).toBe("code");
  });

  it("refuses anything else at boot, naming the option", () => {
    expect(() => siteHomePageOption("Code")).toThrow(
      /siteHomePage must be "pages" or "code"/
    );
  });
});
