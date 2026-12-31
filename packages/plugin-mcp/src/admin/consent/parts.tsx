/**
 * The pieces the page's cards share: the heading that takes focus as a card
 * opens, a warning box, and what the page says about an app.
 *
 * @module admin/consent/parts
 */
import { useEffect, useRef, type JSX, type ReactNode } from "react";

import type { AskAnswer } from "../../oauth/sign-in/consent-request";

import { Icon, type IconName } from "./icons";
import * as words from "./words";

export const QUIET = "text-[12.5px] leading-[18px] text-muted-foreground";

/** A button whose words hold a name, which may take several lines. */
export const NAMED_BUTTON =
  "h-auto min-h-11 justify-center whitespace-normal [overflow-wrap:anywhere]";

/** A card's heading. It takes focus as the card opens, so it is read first. */
export function Heading({
  describedBy,
  children,
}: {
  /** The id of the lines to read with it, where they are the card's point. */
  describedBy?: string;
  children: ReactNode;
}): JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <h1
      ref={heading}
      tabIndex={-1}
      aria-describedby={describedBy}
      className="text-xl leading-[27px] font-semibold tracking-[-0.02em] text-balance [overflow-wrap:anywhere] text-foreground focus:outline-none"
    >
      {children}
    </h1>
  );
}

/** Something to weigh before allowing; the words carry it, not the colour. */
export function Warning({ children }: { children: ReactNode }): JSX.Element {
  return (
    <p
      role="note"
      className="flex gap-2.5 rounded-lg border border-warning-border bg-warning-surface p-3 text-[13px] leading-[19px] text-foreground"
    >
      <Icon name="warning" className="mt-0.5 size-4 text-warning-text" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}

/** What only whoever helps would ask for, closed until it is opened. */
export function Technical({ children }: { children: string }): JSX.Element {
  return (
    <details className={QUIET}>
      <summary className="cursor-pointer">{words.TECHNICAL}</summary>
      <code className="mt-1 block font-mono [overflow-wrap:anywhere]">
        {children}
      </code>
    </details>
  );
}

function Fact({
  icon,
  children,
}: {
  icon: IconName;
  children: ReactNode;
}): JSX.Element {
  return (
    <li className="flex gap-2.5">
      <Icon name={icon} className="mt-0.5 size-4 text-muted-foreground" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </li>
  );
}

/**
 * A place's host, all of it as readable as the words around it, with the part
 * its owner registered in bold: `accounts.` before it says nothing about them.
 */
function Host({
  place: { domain, host },
}: {
  place: AskAnswer["app"]["returnsTo"];
}): JSX.Element {
  const at = host.lastIndexOf(domain);
  if (at < 0) return <>{host}</>;
  return (
    <>
      {host.slice(0, at)}
      <strong className="font-semibold">{domain}</strong>
      {host.slice(at + domain.length)}
    </>
  );
}

/** Who published the app, or where it runs: straight under its name. */
function PublishedBy({ app }: { app: AskAnswer["app"] }): JSX.Element {
  const [label, place] = app.returnsToThisComputer
    ? [words.ON_THIS_COMPUTER, null]
    : app.publishedBy !== null
      ? [words.PUBLISHED_BY, app.publishedBy]
      : [words.SENDS_BACK, app.returnsTo];
  return (
    <p className="-mt-2.5 text-sm leading-5 [overflow-wrap:anywhere] text-foreground">
      {label}
      {place === null ? null : (
        <>
          {" "}
          <Host place={place} />
        </>
      )}
    </p>
  );
}

/** The app and the site it asks to connect to, as two marks. */
function Marks({ app, site }: { app: string; site: string }): JSX.Element {
  const tile =
    "grid size-11 place-items-center rounded-lg text-lg font-semibold uppercase";
  const first = (name: string) => [...name.trim()][0] ?? "";
  return (
    <div aria-hidden="true" className="flex items-center gap-2">
      <span className={`${tile} border border-border bg-background`}>
        {first(app)}
      </span>
      <span className="w-6 border-t border-dashed border-muted-foreground" />
      <span className={`${tile} bg-foreground text-background`}>
        {first(site)}
      </span>
    </div>
  );
}

/** Who asks: the app's name as its own claim, then what the site knows of it. */
export function WhoAsks({
  app,
  site,
  person,
  heading,
  detailsChanged = false,
}: {
  app: AskAnswer["app"];
  site: string;
  person: string | null;
  heading: string;
  detailsChanged?: boolean;
}): JSX.Element {
  const { returnsTo, returnsToThisComputer, publishedBy } = app;
  return (
    <>
      <Marks app={app.name} site={site} />
      <Heading>{heading}</Heading>
      <PublishedBy app={app} />
      <ul className="m-0 grid list-none gap-2 p-0 text-[13px] leading-[19px]">
        <Fact icon="info">
          {app.kind === "by-hand" ? words.NAMED_HERE : words.NOT_VERIFIED}
        </Fact>
        {returnsToThisComputer && publishedBy !== null ? (
          <Fact icon="info">
            {words.PUBLISHED_BY} <Host place={publishedBy} />
          </Fact>
        ) : null}
        <Fact icon="back">
          {returnsToThisComputer ? words.SENDS_BACK_HERE : words.SENDS_BACK}{" "}
          {returnsToThisComputer ? "(" : null}
          <Host place={returnsTo} />
          {returnsToThisComputer ? ")" : null}
        </Fact>
        <Fact icon="person">{words.actsAs(person)}</Fact>
        {detailsChanged ? (
          <Fact icon="warning">{words.DETAILS_CHANGED}</Fact>
        ) : null}
      </ul>
      {returnsToThisComputer ? <Warning>{words.LOCAL_WARNING}</Warning> : null}
    </>
  );
}
