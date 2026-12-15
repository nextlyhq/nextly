"use client";

/**
 * The sidebar's card for a header or footer selected on the canvas.
 *
 * A click on the header used to do nothing and leave the last block's
 * settings in the sidebar, so it looked broken. Selected now, the header is
 * explained here: it is the site header, which header & footer set it comes
 * from, how many pages show it (so a change here changes all of them), the
 * way to edit it for someone who may edit components, and where a page
 * chooses a different one. While it is still the site's starter, the card
 * also offers "Use a component ▾" to replace it in its set.
 *
 * The count is the component's reach, the same number its own view's banner
 * says, read through the component facts the editor already asks
 * (`component-page-reach`), never counted again here.
 *
 * @module admin/editor/header-footer/region-card
 */
import type { RegionArea } from "@nextlyhq/blocks-engine";
import { Button } from "@nextlyhq/ui";
import { useId, type JSX, type ReactNode } from "react";

import { useComponentFacts } from "../../component-facts-client";
import { useMayManageSite } from "../../may-manage-site";
import {
  siteRegionName,
  useMayOfferAnotherPart,
  UseAnotherPartOnPage,
  type RegionCardFacts,
} from "../../page-layout";

import { UseAComponent } from "./use-a-component";

/** How many pages show the region, or nothing while that is not known. */
type PagesShown =
  | { readonly count: number; readonly complete: boolean }
  | undefined;

/** The area as a sentence says it: "header", "footer". */
function areaWord(area: RegionArea): "header" | "footer" {
  return area === "header" ? "header" : "footer";
}

/**
 * What Delete says while a header or footer is selected: it is not the
 * page's to remove, and where it is changed. A Single always shows the site
 * default, so its header is changed in the list of sets, not its settings.
 */
export function regionRefusal(
  area: RegionArea,
  on: { readonly single?: boolean } = {}
): string {
  const where = on.single === true ? "Settings" : "Page settings";
  return `The site ${areaWord(area)} isn't part of this page. Change it in ${where}.`;
}

/** Where the region comes from, as the card's sentence opens. */
function fromSentence(facts: RegionCardFacts): string {
  if (facts.from === "page") return `${facts.setTitle}, chosen for this page.`;
  if (facts.from === "site") {
    return `The site's default ${areaWord(facts.area)}.`;
  }
  return `From the ${facts.setTitle} header & footer.`;
}

/** Where the region comes from and how far a change to it reaches. */
function reachSentence(facts: RegionCardFacts, pages: PagesShown): string {
  const from = fromSentence(facts);
  // Nothing counted, or a count of none, which an unsaved choice of set can
  // give: the sentence says what is true without a number.
  if (pages === undefined || pages.count === 0) {
    return `${from} Changes here change every page that shows it.`;
  }
  const noun = pages.count === 1 ? "page" : "pages";
  const count = pages.complete
    ? `${pages.count} ${noun}`
    : `at least ${pages.count} ${noun}`;
  return `${from} It shows on ${count}, so changes here change all of them.`;
}

/**
 * The card for a selected header or footer: drawn from the region's facts,
 * the pages that show it, and the host's two ways on.
 */
export function RegionCard({
  facts,
  pages,
  onEdit,
  onOpenSettings,
  replace,
  another,
  onShowSetSettings,
  onShowSiteSettings,
}: {
  facts: RegionCardFacts;
  pages: PagesShown;
  /**
   * "Use another header on this page", beside Edit: the page's own Header
   * (or Footer) row's choice, offered from the header itself. Absent on a
   * Single and on a set's own screen, where a page chooses nothing.
   */
  another?: ReactNode;
  /** Edit the region; absent for someone who may not edit components. */
  onEdit: (() => void) | undefined;
  /** Open the page's settings, where it chooses its header and footer. */
  onOpenSettings: () => void;
  /** The way to replace the starter, beside Edit; absent for any other. */
  replace?: ReactNode;
  /**
   * On a set's own screen, where the header is chosen in the set's settings
   * rather than a page's: shows them. Absent, the card says where a page
   * chooses a different one.
   */
  onShowSetSettings?: (() => void) | undefined;
  /**
   * Opens the site's Settings: where a Single, which always shows the site
   * default, has a different one chosen.
   */
  onShowSiteSettings?: (() => void) | undefined;
}): JSX.Element {
  const headingId = useId();
  const name = siteRegionName(facts.area);
  const word = areaWord(facts.area);
  return (
    <section
      aria-labelledby={headingId}
      className="nx-pb-region-card"
      data-region-card={facts.area}
    >
      <div className="nx-pb-region-card__head">
        <span className="nx-pb-region-card__tag" aria-hidden="true">
          {word === "header" ? "Header" : "Footer"}
        </span>
        <h2 id={headingId} className="nx-pb-setting__heading">
          {name}
        </h2>
      </div>
      <p className="nx-pb-setting__line nx-pb-region-card__line--relaxed">
        {reachSentence(facts, pages)}
      </p>
      {facts.note === undefined ? null : (
        <p className="nx-pb-setting__line">{facts.note}</p>
      )}
      {onEdit === undefined ? (
        <p className="nx-pb-setting__line">
          {`You can't change the site ${word}. Ask someone who can edit components.`}
        </p>
      ) : null}
      <CardActions
        word={word}
        onEdit={onEdit}
        replace={replace}
        another={another}
      />
      {facts.single === true ? (
        <ChooseInSiteSettings
          word={word}
          onShowSiteSettings={onShowSiteSettings}
        />
      ) : another !== undefined ? null : (
        <ChooseAnother
          word={word}
          onOpenSettings={onOpenSettings}
          onShowSetSettings={onShowSetSettings}
        />
      )}
    </section>
  );
}

/** The card's actions: Edit, the starter's replacement, another for the page. */
function CardActions({
  word,
  onEdit,
  replace,
  another,
}: {
  word: "header" | "footer";
  onEdit: (() => void) | undefined;
  replace: ReactNode;
  another: ReactNode;
}): JSX.Element | null {
  if (onEdit === undefined && replace === undefined && another === undefined) {
    return null;
  }
  return (
    <div className="nx-pb-region-card__actions">
      {onEdit === undefined ? null : (
        <Button type="button" size="sm" onClick={onEdit}>
          {word === "header" ? "Edit header" : "Edit footer"}
        </Button>
      )}
      {replace}
      {another}
    </div>
  );
}

/**
 * Where a different header (or footer) is chosen: a page's settings, or on a
 * set's own screen, the set's settings, each a link that shows them.
 */
function ChooseAnother({
  word,
  onOpenSettings,
  onShowSetSettings,
}: {
  word: "header" | "footer";
  onOpenSettings: () => void;
  onShowSetSettings: (() => void) | undefined;
}): JSX.Element {
  const inSet = onShowSetSettings !== undefined;
  return (
    <p className="nx-pb-setting__line nx-pb-region-card__line--relaxed">
      {inSet
        ? `To use a different ${word} in this set, choose one in `
        : `To use a different ${word} on this page, change it in `}
      <button
        type="button"
        className="nx-pb-region-card__link"
        onClick={onShowSetSettings ?? onOpenSettings}
      >
        {inSet ? "its settings" : "Page settings"}
      </button>
      .
    </p>
  );
}

/**
 * Where a Single's different header is chosen: it always shows the site
 * default, and its settings hold no choice, so the site's Settings, where
 * the default is chosen. Named without a link where nothing opens it.
 */
function ChooseInSiteSettings({
  word,
  onShowSiteSettings,
}: {
  word: "header" | "footer";
  onShowSiteSettings: (() => void) | undefined;
}): JSX.Element {
  return (
    <p className="nx-pb-setting__line nx-pb-region-card__line--relaxed">
      {`This page always shows the site's default ${word}. To change it, go to `}
      {onShowSiteSettings === undefined ? (
        "Settings"
      ) : (
        <button
          type="button"
          className="nx-pb-region-card__link"
          onClick={onShowSiteSettings}
        >
          Settings
        </button>
      )}
      .
    </p>
  );
}

/**
 * The card for the region selected, with the pages that show it read from
 * the component's facts: asked each time a region is selected, so a set
 * published elsewhere since is counted.
 */
export function SelectedRegionCard({
  facts,
  onEdit,
  onOpenSettings,
  onShowSetSettings,
  onShowSiteSettings,
}: {
  facts: RegionCardFacts;
  /** Edit it in place, on the page; absent where the author may not. */
  onEdit: (() => void) | undefined;
  onOpenSettings: () => void;
  /** On a set's own screen: shows the set's settings, where it is chosen. */
  onShowSetSettings?: (() => void) | undefined;
  /**
   * Opens the site's Settings, for a Single's card: a link for those who may
   * change the site's header there, and the word alone for anyone else.
   */
  onShowSiteSettings?: (() => void) | undefined;
}): JSX.Element {
  const read = useComponentFacts(facts.componentId);
  const mayOffer = useMayOfferAnotherPart();
  const mayManageSite = useMayManageSite();
  const offerAnother =
    mayOffer && facts.single !== true && onShowSetSettings === undefined;
  return (
    <RegionCard
      facts={facts}
      pages={read?.pages}
      onEdit={onEdit}
      onOpenSettings={onOpenSettings}
      onShowSetSettings={onShowSetSettings}
      onShowSiteSettings={mayManageSite ? onShowSiteSettings : undefined}
      // A page's own choice, offered where a page is being edited: not on a
      // Single, which always shows the site's, nor on a set's own screen.
      {...(offerAnother
        ? { another: <UseAnotherPartOnPage part={facts.area} /> }
        : {})}
      // On a set's own screen the starter is replaced in its settings'
      // picker, as any header is, not by a write to the published set; a
      // part chosen on its own comes from no set to replace it in.
      {...(facts.starter &&
      onShowSetSettings === undefined &&
      facts.from === undefined
        ? {
            replace: (
              <UseAComponent
                area={facts.area}
                setId={facts.setId}
                current={facts.componentId}
              />
            ),
          }
        : {})}
    />
  );
}
