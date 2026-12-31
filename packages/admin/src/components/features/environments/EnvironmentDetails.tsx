"use client";

/**
 * The environment mark's details, drawn inside its popover once the mark is
 * opened: which copy of the site this is, then Environment, Label, Stamp,
 * Held and Does, and a link to Settings › Environments for a person who may
 * read settings (everyone else is told only they see the rest).
 *
 * Its own module, fetched by the mark only when it is opened: the shell every
 * page shares keeps the mark and not its details' words.
 *
 * @module components/features/environments/EnvironmentDetails
 */

import { Popover, PopoverAnchor, PopoverContent } from "@nextlyhq/ui";
import type React from "react";

import { useSearchCheck } from "@admin/components/features/dashboard/use-search-check";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useGeneralSettings } from "@admin/hooks/queries/useGeneralSettings";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { READ_SETTINGS } from "@admin/lib/permissions/system-policy";

import {
  asksSearch,
  environmentDetails,
  type EnvironmentDetails as Details,
} from "./environment-details-model";
import type { EnvironmentMark } from "./environment-mark-model";
import { Words } from "./Words";

/** What the details are drawn from: the mark, and the answer it was read from. */
export interface EnvironmentDetailsProps {
  mark: EnvironmentMark;
  answer: Record<string, unknown>;
  /** Closes the details: following their link leaves the page they opened on. */
  onLeave?: () => void;
}

/** One row: its name, and what it says. */
function Row({
  name,
  children,
}: {
  name: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <>
      <dt className="border-t border-border py-1.5 pr-3.5 whitespace-nowrap text-muted-foreground">
        {name}
      </dt>
      <dd className="m-0 border-t border-border py-1.5 break-words">
        {children}
      </dd>
    </>
  );
}

/** The details as drawn from their model. */
function EnvironmentDetailsView({
  details,
  maySeeSettings,
  onLeave,
}: {
  details: Details;
  /**
   * Whether the reader may read settings: the link to the rest. Null while
   * that isn't known, which draws neither the link nor the note, so the note
   * never shows to a person who may.
   */
  maySeeSettings: boolean | null;
  onLeave?: () => void;
}): React.JSX.Element {
  const waits = details.held.held
    ? details.held.waiting === 0
      ? ""
      : ` ${details.held.waiting} ${details.held.waiting === 1 ? "thing waits" : "things wait"}.`
    : "";
  return (
    <div className="grid gap-2.5 text-[13px]" data-testid="environment-details">
      <h2 className="m-0 text-sm font-semibold tracking-[-0.01em]">
        {details.heading}
      </h2>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)]">
        <Row name="Environment">
          <Words words={details.environment} />
        </Row>
        {details.label !== null && (
          <Row name="Label">
            {details.label}{" "}
            <span className="text-muted-foreground">
              · this site&apos;s own name for it, from the config
            </span>
          </Row>
        )}
        <Row name="Stamp">{details.stamp}</Row>
        <Row name="Held">
          {details.held.held ? (
            <>
              <b className="font-semibold">Yes: nothing is sent.</b>
              {waits}
            </>
          ) : (
            "No"
          )}
        </Row>
        <Row name="Does">{details.does}</Row>
      </dl>
      {maySeeSettings === null ? null : maySeeSettings ? (
        <Link
          href={ROUTES.SETTINGS_ENVIRONMENTS}
          onClick={onLeave}
          className="justify-self-start font-medium text-foreground underline underline-offset-[3px]"
        >
          Settings › Environments
        </Link>
      ) : (
        <p className="m-0 text-muted-foreground">
          Only people who may read settings see the rest.
        </p>
      )}
    </div>
  );
}

/** The details for the signed-in person, read from the mark's answer. */
function EnvironmentDetails({
  mark,
  answer,
  onLeave,
}: EnvironmentDetailsProps): React.JSX.Element | null {
  const search = useSearchCheck(asksSearch(answer));
  const settings = useGeneralSettings();
  const { hasPermission, hasAnswer } = useCurrentUserPermissions();
  const name = settings.data?.applicationName ?? null;
  const details = environmentDetails(answer, mark, {
    name: name !== null && name.trim() !== "" ? name : null,
    search,
  });
  if (details === null) return null;
  return (
    <EnvironmentDetailsView
      details={details}
      maySeeSettings={hasAnswer ? hasPermission(READ_SETTINGS) : null}
      onLeave={onLeave}
    />
  );
}

/** What the details' popover is drawn from: the mark's button, and whether it is open. */
export interface EnvironmentDetailsPopoverProps
  extends EnvironmentDetailsProps {
  /** What the mark's button names as the popup it controls. */
  id: string;
  /** The mark's button, which the popover opens under and gives focus back to. */
  anchor: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The details in their popover, opened under the mark's button. The button
 * itself is in the shell every page shares and toggles the popover, so a
 * press on it is not taken for a press outside; closing gives it focus back.
 */
export function EnvironmentDetailsPopover({
  id,
  anchor,
  open,
  onOpenChange,
  mark,
  answer,
}: EnvironmentDetailsPopoverProps): React.JSX.Element {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        id={id}
        align="start"
        sideOffset={6}
        aria-label="This site's environment"
        onInteractOutside={event => {
          if (
            event.target instanceof Node &&
            anchor.current?.contains(event.target) === true
          ) {
            event.preventDefault();
          }
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          anchor.current?.focus();
        }}
        className="w-[340px] max-w-[calc(100vw-24px)] rounded-lg px-4 py-3.5 shadow-[0_10px_24px_-6px_rgb(0_0_0/0.18),0_2px_6px_rgb(0_0_0/0.06)]"
      >
        <EnvironmentDetails
          mark={mark}
          answer={answer}
          onLeave={() => onOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
  );
}
