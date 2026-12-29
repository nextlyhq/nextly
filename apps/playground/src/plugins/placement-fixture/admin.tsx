"use client";

/**
 * The placement fixtures' pages (`./plugin`): each names itself by its
 * address, so the browser spec can tell which page opened, and the unplaced
 * plugin's hub links to its hidden page, the only way to it besides its
 * address. Registered by the side-effect import in the admin's page.
 *
 * @module plugins/placement-fixture/admin
 */
import { ApprovalFrame, registerComponents } from "@nextlyhq/plugin-sdk/admin";

import {
  COMPONENTS,
  UNPLACED_PAGES,
  UNPLACED_SLUG,
  pageHref,
} from "./constants";

/** The last part of the address this page is open at. */
function pageName(): string {
  if (typeof window === "undefined") return "";
  return window.location.pathname.split("/").filter(Boolean).at(-1) ?? "";
}

function Page() {
  return (
    <section data-testid="placement-fixture-page">
      <h1>Placement fixture: {pageName()}</h1>
    </section>
  );
}

function Hub() {
  return (
    <section data-testid="placement-fixture-page">
      <h1>Placement fixture: {UNPLACED_PAGES.hub}</h1>
      <a href={pageHref(UNPLACED_SLUG, UNPLACED_PAGES.hidden)}>
        Open the hidden page
      </a>
    </section>
  );
}

/** A page drawn on its own, as one that asks one thing is. */
function Solo() {
  return (
    <ApprovalFrame>
      <h1 className="text-xl font-semibold">Placement fixture: solo</h1>
      <p className="text-sm text-muted-foreground">Asks one thing.</p>
    </ApprovalFrame>
  );
}

registerComponents({
  [COMPONENTS.page]: Page,
  [COMPONENTS.hub]: Hub,
  [COMPONENTS.solo]: Solo,
});
