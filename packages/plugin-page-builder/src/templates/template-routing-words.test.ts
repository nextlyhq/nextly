/**
 * Who may set a template's address is said one way everywhere, by the name
 * of the permission the plugin declares.
 */
import { describe, expect, it } from "vitest";

import { MANAGE_TEMPLATE_ROUTING_DECLARATION } from "./template-routing";
import {
  MANAGE_TEMPLATE_ROUTING_LABEL,
  TEMPLATE_ROUTING_WORDS,
} from "./template-routing-words";

describe("who may set a template's address", () => {
  it("names the permission as the plugin declares it", () => {
    expect(MANAGE_TEMPLATE_ROUTING_LABEL).toBe(
      MANAGE_TEMPLATE_ROUTING_DECLARATION.label
    );
  });

  it("says it the same way in every place", () => {
    expect(TEMPLATE_ROUTING_WORDS).toEqual({
      onlyTheyCanSetThis:
        "Only someone with the “Manage template routing” permission can set or change this address.",
      onlyTheyCanChange:
        "Only someone with the “Manage template routing” permission can change it.",
      theyCanSetTheAddress:
        "Someone with the “Manage template routing” permission can set the address.",
      theyCanSetIt:
        "Someone with the “Manage template routing” permission can set it.",
      alternateHasNoAddress:
        "This template has no address of its own: entries that pick it are served at the address of their collection's default template.",
    });
  });
});
