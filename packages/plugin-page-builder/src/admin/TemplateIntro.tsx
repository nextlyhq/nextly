"use client";

/**
 * What a collection template is, said where people first meet one: one plain
 * line and a small picture of the idea, an entry's form, one shared design,
 * and the page each entry gets at the collection's address ("/blog/hello"
 * where the address is known).
 *
 * Drawn on the Design card of an entry whose collection has no template, and
 * in the Pages panel's empty Collection templates group, so both say the same
 * thing. The card reads the line first and names the page by its address
 * under the picture; the narrower panel draws the picture first and names
 * the last step "Its page", with the address in the picture's address bar.
 * The picture is read aloud as one image, its steps in words, the page's
 * address with them.
 *
 * @module admin/TemplateIntro
 */
import { ArrowRight } from "lucide-react";
import type { JSX } from "react";

import { TEMPLATE_INTRO_WORDS as WORDS } from "./entry-designs-client";

/** Where the intro is drawn, which sets its order and the last caption. */
export type TemplateIntroPlace = "card" | "panel";

/** One gray bar of a sketched page; `block` draws a taller one, an image. */
function Bar({
  width,
  block = false,
}: {
  width?: string;
  block?: boolean;
}): JSX.Element {
  return (
    <i
      className={[
        "block rounded-sm",
        block ? "h-2.5 bg-secondary" : "h-1 bg-border",
      ].join(" ")}
      style={width === undefined ? undefined : { width }}
    />
  );
}

/** One step of the picture: a sketch with its caption under it. */
function Step({
  caption,
  children,
  site = false,
  mono = false,
}: {
  caption: string;
  children: JSX.Element | JSX.Element[];
  site?: boolean;
  mono?: boolean;
}): JSX.Element {
  return (
    <div className="grid min-w-0 justify-items-center gap-1 text-center text-[10.5px] leading-[13px] text-muted-foreground">
      <div
        className={[
          "grid h-[46px] w-full content-start overflow-hidden rounded-[5px] border border-border bg-card",
          site ? "max-w-[92px]" : "max-w-[72px] gap-[3px] p-[5px]",
        ].join(" ")}
      >
        {children}
      </div>
      <span
        title={caption}
        className={
          mono
            ? "max-w-full truncate font-mono text-[10px] font-semibold text-foreground"
            : "max-w-full truncate"
        }
      >
        {caption}
      </span>
    </div>
  );
}

/** The arrow between two steps. */
function Arrow(): JSX.Element {
  return (
    <ArrowRight
      className="size-3.5 shrink-0 text-muted-foreground"
      aria-hidden="true"
    />
  );
}

/**
 * The picture: the entry's form, the shared design, and the entry's page at
 * `page`.
 */
export function TemplateFlowPicture({
  singular,
  page,
  place,
}: {
  singular: string;
  page: string;
  place: TemplateIntroPlace;
}): JSX.Element {
  return (
    <div
      role="img"
      aria-label={WORDS.pictureLabel(singular, page)}
      data-template-intro-picture=""
      className="grid grid-cols-[1fr_auto_1fr_auto_1.5fr] items-center gap-1.5 rounded-lg border border-border bg-muted px-2 py-2.5"
    >
      <Step caption={WORDS.form(singular)}>
        <Bar width="60%" />
        <Bar block />
        <Bar />
        <Bar width="70%" />
      </Step>
      <Arrow />
      <Step caption={WORDS.sharedDesign}>
        <Bar width="80%" />
        <i className="block h-3.5 rounded-sm bg-secondary" />
        <Bar />
        <Bar width="60%" />
      </Step>
      <Arrow />
      <Step
        caption={place === "card" ? page : WORDS.itsPage}
        mono={place === "card"}
        site
      >
        <span className="block h-2.5 truncate bg-secondary px-[3px] text-left font-mono text-[6.5px] font-semibold leading-[10px] text-muted-foreground">
          {page}
        </span>
        <span className="grid gap-[3px] p-1">
          <Bar width="70%" />
          <Bar block />
          <Bar />
        </span>
      </Step>
    </div>
  );
}

/**
 * The line and the picture, for a collection named `singular` served at
 * `address` (null while it has none).
 */
export function TemplateIntro({
  singular,
  address,
  place,
}: {
  singular: string;
  address: string | null;
  place: TemplateIntroPlace;
}): JSX.Element {
  const line = (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {WORDS.line(singular)}
    </p>
  );
  const picture = (
    <TemplateFlowPicture
      singular={singular}
      page={WORDS.examplePage(address)}
      place={place}
    />
  );
  return place === "card" ? (
    <>
      {line}
      {picture}
    </>
  ) : (
    <>
      {picture}
      {line}
    </>
  );
}
