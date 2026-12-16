"use client";

/**
 * Page settings' General tab: the page's title and its address, drawn by the
 * entry form's own renderer (so their rules and validation are the form's),
 * the address with the entry header's copy and in-place edit; then the page's
 * header & footer, and its search and sharing: what a plugin that edits SEO
 * says there (`settings-search`), or, where none does, the builder's own
 * read-only preview of a shared link, built from the page itself.
 *
 * A document that is not a page (a component, a template) keeps its own
 * settings here as they were: its fields as the form draws them, then its
 * search and sharing the same way.
 *
 * @module admin/editor/page-settings/settings-general
 */
import {
  adminMediaSrc,
  useDocumentField,
  useEntryFieldsPanel,
} from "@nextlyhq/plugin-sdk/admin";
import { Badge } from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";
import type { Control, FieldValues } from "react-hook-form";

import {
  HOMEPAGE_BADGE,
  homePageAddressLine,
  OWN_ADDRESS_LABEL,
  OWN_ADDRESS_NOTE,
} from "../../../home-page/words";
import { useIsHomePage } from "../../home-page-client";
import { PageLayoutPicker } from "../../page-layout";

import { useSavedAddress, type SettingsAddress } from "./settings-address";
import type { SettingsPlace } from "./settings-place";
import { SearchPlace } from "./settings-search";
import type { SharePreview } from "./share-preview";

export interface PageGeneralProps {
  /** The form path of the field the builder edits, which is never drawn. */
  fieldName: string;
  /** The page's header & footer menu, or null for a page without one. */
  headerFooter: ReactNode | null;
  share: SharePreview;
  /**
   * The Settings place, where a plugin that edits SEO draws the page's
   * search and sharing; null for a document that offers none.
   */
  place: SettingsPlace | null;
  /** The saved page whose address may sit beneath another page's. */
  address: SettingsAddress | null;
  open: boolean;
  /**
   * Whether the page adds code or CSS of its own this reader may not see:
   * said in one line, never shown.
   */
  holdsHiddenCode?: boolean;
}

/**
 * What General says of a page's own code or CSS to someone the Code tab isn't
 * shown to. Changing it needs the permission; reading it doesn't, since the
 * page's document carries it to anyone who may edit the page, so the line
 * doesn't claim they can't see it.
 */
const PAGE_CODE_HIDDEN_LINE =
  "This page adds its own code or CSS. Only people who can change site settings can edit it; anyone who can edit the page can read it.";

/**
 * The fields the General tab draws as the page's identity: its title, and
 * its slug, drawn as its address.
 */
const TITLE_FIELD = "title";
const SLUG_FIELD = "slug";

/** General on a page: Title, Address, Header & footer, then sharing. */
export function PageGeneral({
  fieldName,
  headerFooter,
  share,
  place,
  address,
  open,
  holdsHiddenCode = false,
}: PageGeneralProps): JSX.Element {
  const identity = useEntryFieldsPanel(fieldName, {
    presentation: "dialog",
    group: "page",
  });
  const home = useIsHomePage(address?.page);
  return (
    <div className="nx-pb-page-settings__tab">
      {home && address !== null ? (
        <HomepageIdentity fieldName={fieldName} address={address} open={open} />
      ) : identity === null && address === null ? null : (
        <section className="nx-pb-page-settings__section">
          {identity}
          {address === null ? null : (
            <NestedAddressHint address={address} open={open} />
          )}
        </section>
      )}
      {headerFooter}
      {holdsHiddenCode ? (
        <p className="nx-pb-setting__note" data-page-code-line="">
          {PAGE_CODE_HIDDEN_LINE}
        </p>
      ) : null}
      <SearchPlace
        place={place}
        at="general"
        plain={<ShareSection share={share} />}
      />
    </div>
  );
}

/**
 * The page's "Header & footer" menu, the one the right panel and the entry
 * page draw, held as the title is: a past version on screen, a colleague's
 * claim, a reader who may not edit. The menu writes the form directly, so it
 * is told rather than trusted to ask.
 */
export function HeaderFooterMenu({
  control,
}: {
  control: Control<FieldValues>;
}): JSX.Element | null {
  const held = useDocumentField("title")?.writable === false;
  return <PageLayoutPicker control={control} disabled={held} />;
}

/**
 * General on a document that is not a page: its fields as the form draws
 * them, then the share preview, as its settings have always been.
 */
export function DocumentGeneral({
  fieldName,
  share,
  place,
}: Pick<PageGeneralProps, "fieldName" | "share" | "place">): JSX.Element {
  const fields = useEntryFieldsPanel(fieldName, { presentation: "dialog" });
  return (
    <div className="nx-pb-page-settings__tab">
      {fields === null ? null : (
        <section className="nx-pb-page-settings__section">{fields}</section>
      )}
      <SearchPlace
        place={place}
        at="general"
        plain={<ShareSection share={share} />}
      />
    </div>
  );
}

/**
 * The hint that a page's address can sit beneath another page's. Only the
 * plugin's own Pages may, and only theirs have an address the plugin's own
 * read answers, so it is shown where that read finds one: never while it is
 * read, or for a page of another collection.
 */
function NestedAddressHint({
  address,
  open,
}: {
  address: SettingsAddress;
  open: boolean;
}): JSX.Element | null {
  const path = useSavedAddress(address, open).data?.path;
  if (path === null || path === undefined) return null;
  return (
    <p className="nx-pb-setting__hint" data-nested-address-hint="">
      To put this page beneath another, use / in its address, as in{" "}
      <span className="nx-pb-setting__mono">docs/getting-started</span>.
    </p>
  );
}

/**
 * The homepage's title and addresses: first its address as visitors reach
 * it, `/`, read-only and badged, with the line saying its own address
 * redirects there; then that own address, the one stored and edited, kept
 * for when another page is the homepage. No hint about nesting: the
 * homepage is reached at `/`, beneath nothing.
 */
function HomepageIdentity({
  fieldName,
  address,
  open,
}: {
  fieldName: string;
  address: SettingsAddress;
  open: boolean;
}): JSX.Element {
  const title = useEntryFieldsPanel(fieldName, {
    presentation: "dialog",
    group: "page",
    leaveOut: [SLUG_FIELD],
  });
  const own = useEntryFieldsPanel(fieldName, {
    presentation: "dialog",
    group: "page",
    leaveOut: [TITLE_FIELD],
    addressLabel: OWN_ADDRESS_LABEL,
  });
  const path = useSavedAddress(address, open).data?.path ?? null;
  return (
    <section className="nx-pb-page-settings__section" data-homepage-address="">
      {title}
      <div
        role="group"
        aria-labelledby="homepage-address"
        className="nx-pb-page-settings__home"
      >
        <p id="homepage-address" className="nx-pb-setting__label">
          Address
        </p>
        <p className="nx-pb-page-settings__home-address">
          <span className="nx-pb-setting__mono">/</span>
          <Badge variant="outline">{HOMEPAGE_BADGE}</Badge>
        </p>
        {path === null || path === "/" ? null : (
          <p className="nx-pb-setting__hint nx-pb-page-settings__home-line">
            {homePageAddressLine(path)}
          </p>
        )}
      </div>
      {own}
      <p className="nx-pb-setting__hint">{OWN_ADDRESS_NOTE}</p>
    </section>
  );
}

/**
 * How a shared link to the page would look, and where it comes from: drawn
 * only where no plugin edits SEO, so it never stands beside another preview.
 */
function ShareSection({ share }: { share: SharePreview }): JSX.Element {
  return (
    <section
      aria-labelledby="settings-share-title"
      className="nx-pb-page-settings__section"
    >
      <h3 id="settings-share-title" className="nx-pb-setting__title">
        Search and sharing
      </h3>
      <SharePreviewCard share={share} />
      <p className="nx-pb-setting__hint">
        {"Approximate: your site's metadata may differ."}
      </p>
      <p className="nx-pb-setting__note">
        {
          "Built from this page's title, first heading and first image. The SEO plugin lets you set them yourself."
        }
      </p>
    </section>
  );
}

/** How a shared link would look: image, title and description. */
function SharePreviewCard({ share }: { share: SharePreview }): JSX.Element {
  return (
    <figure aria-label="Share preview" className="nx-pb-share-card">
      {share.image === undefined ? null : share.image.kind === "url" ? (
        <img
          src={adminMediaSrc(share.image.url)}
          alt=""
          className="nx-pb-share-card__image"
        />
      ) : (
        <div className="nx-pb-share-card__no-image">
          {share.image.kind === "media"
            ? "Image from the media library"
            : "Image from another site"}
        </div>
      )}
      <figcaption className="nx-pb-share-card__caption">
        <span className="nx-pb-setting__title">{share.title}</span>
        {share.description === undefined ? null : (
          <span className="nx-pb-setting__note nx-pb-share-card__description">
            {share.description}
          </span>
        )}
      </figcaption>
    </figure>
  );
}
