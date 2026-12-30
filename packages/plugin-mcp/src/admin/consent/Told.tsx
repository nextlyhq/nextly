/**
 * A card that tells a person one thing: how their answer went, or why the
 * request can't go on. It names the app only where the site knows it, which it
 * doesn't before the app is checked.
 *
 * @module admin/consent/Told
 */
import { Button } from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useId, useState, type JSX } from "react";

import { Icon, type IconName } from "./icons";
import { leaveFor } from "./leave";
import { Heading, NAMED_BUTTON, QUIET, Technical } from "./parts";
import type { Telling } from "./tellings";
import * as words from "./words";

const TILES = {
  done: "border-success-border text-success-text",
  no: "border-border text-muted-foreground",
  wait: "border-warning-border bg-warning-surface text-warning-text",
} as const;

export function Told({
  telling,
  onRetry,
}: {
  telling: Telling;
  /** Ask the site again, for a telling that offers it. */
  onRetry: () => void;
}): JSX.Element {
  const { tone, icon, heading, lines, action, details } = telling;
  const linesId = useId();
  return (
    <>
      <Tile tone={tone} icon={icon} />
      <Heading describedBy={linesId}>{heading}</Heading>
      <Lines id={linesId} lines={lines} />
      {action === "retry" ? (
        <Button type="button" className="h-11 justify-center" onClick={onRetry}>
          {words.TRY_AGAIN}
        </Button>
      ) : null}
      {action === "open-access" ? (
        <Button asChild className="h-11 justify-center">
          <a href={words.ACCESS_PAGE}>{words.OPEN_ACCESS}</a>
        </Button>
      ) : null}
      {details === null ? null : <Technical>{details}</Technical>}
    </>
  );
}

function Tile({
  tone,
  icon,
}: {
  tone: keyof typeof TILES;
  icon: IconName;
}): JSX.Element {
  return (
    <span
      className={`grid size-11 place-items-center rounded-lg border ${TILES[tone]}`}
    >
      <Icon name={icon} className="size-5" />
    </span>
  );
}

function Lines({
  id,
  lines,
}: {
  id: string;
  lines: readonly string[];
}): JSX.Element {
  return (
    <div id={id} className="grid gap-2 text-sm leading-5">
      {lines.map(line => (
        <p key={line} className="m-0 [overflow-wrap:anywhere]">
          {line}
        </p>
      ))}
    </div>
  );
}

/** How long the page says how it went before it goes back by itself. */
export const LEAVES_AFTER_MS = 3_000;

/** How the person's answer went: said for a moment, then back to the app. */
export function Answered({
  app,
  site,
  granted,
  redirectTo,
}: {
  app: string;
  site: string;
  /** What was allowed, or null for "Don't allow". */
  granted: words.Granted | null;
  redirectTo: string;
}): JSX.Element {
  const linesId = useId();
  const [leaving, setLeaving] = useState(false);
  // Once, by the button or by itself: the address holds a code that works once,
  // and an app that is slow to open would be sent it again.
  useEffect(() => {
    if (leaving) {
      leaveFor(redirectTo);
      return;
    }
    const soon = setTimeout(() => setLeaving(true), LEAVES_AFTER_MS);
    return () => clearTimeout(soon);
  }, [leaving, redirectTo]);
  return (
    <>
      <Tile
        tone={granted === null ? "no" : "done"}
        icon={granted === null ? "no" : "done"}
      />
      <Heading describedBy={linesId}>
        {granted === null ? words.wasNotConnected(app) : words.isConnected(app)}
      </Heading>
      <Lines
        id={linesId}
        lines={[
          granted === null
            ? words.hasBeenTold(app)
            : words.whatItCan(granted, site),
          words.takingYouBack(app),
        ]}
      />
      <Button
        type="button"
        variant={granted === null ? "outline" : "default"}
        className={NAMED_BUTTON}
        disabled={leaving}
        onClick={() => setLeaving(true)}
      >
        {words.backTo(app)}
      </Button>
      {granted === null ? null : (
        <p className={QUIET}>
          {words.MANAGE}{" "}
          {/* In a new tab: this one is about to go back to the app. */}
          <a
            href={words.ACCESS_PAGE}
            target="_blank"
            rel="noopener"
            aria-label={`${words.ACCESS} ${words.NEW_TAB}`}
            className="underline underline-offset-2"
          >
            {words.ACCESS}
          </a>
          .
        </p>
      )}
    </>
  );
}
