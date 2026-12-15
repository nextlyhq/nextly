/**
 * The environment's inline tag, as System health and Settings › Environments
 * show it: local and staging tinted in their own colour with a dot, live and
 * "No environment" plain, the site's label beside the name where asked, and a
 * red "HELD" while the site is held. The name is always in words, so the
 * colour never carries the meaning alone.
 *
 * @module components/features/environments/EnvironmentTag
 */

import type React from "react";

import { cn } from "@admin/lib/utils";

import { markColour, type EnvironmentMark } from "./environment-mark-model";
import { markName, tagAccessibleName } from "./environment-mark-words";
import { HeldTag } from "./HeldTag";

/** The tag's colours, by the environment's own colour. */
const TAG_COLOURS = {
  local: {
    tag: "border-environment-local-border bg-environment-local-surface",
    name: "text-environment-local",
    dot: "bg-environment-local",
    rule: "border-environment-local-rule",
  },
  staging: {
    tag: "border-environment-staging-border bg-environment-staging-surface",
    name: "text-environment-staging",
    dot: "bg-environment-staging",
    rule: "border-environment-staging-rule",
  },
  plain: {
    tag: "border-border bg-card",
    name: "",
    dot: null,
    rule: "border-border",
  },
} as const;

/** The environment's tag: its name, its label where asked, and HELD while held. */
export function EnvironmentTag({
  mark,
  withLabel,
}: {
  mark: EnvironmentMark;
  /** Shows the site's own label beside the name (System health). */
  withLabel: boolean;
}): React.JSX.Element {
  const colours = TAG_COLOURS[markColour(mark.environment)];
  const label = withLabel ? mark.label : null;
  return (
    <span
      role="img"
      aria-label={tagAccessibleName(mark, withLabel)}
      data-testid="environment-tag"
      className={cn(
        "inline-flex h-[22px] max-w-full min-w-0 items-center gap-1.5 rounded-md border px-[7px] text-xs font-semibold whitespace-nowrap text-foreground",
        colours.tag
      )}
    >
      {colours.dot !== null && (
        <i
          aria-hidden="true"
          className={cn("size-[7px] flex-none rounded-full", colours.dot)}
        />
      )}
      <span className={colours.name}>{markName(mark)}</span>
      {label !== null && (
        <span
          title={label}
          className={cn(
            "max-w-[20ch] truncate border-l pl-1.5 font-medium",
            colours.rule
          )}
        >
          {label}
        </span>
      )}
      {mark.held && <HeldTag />}
    </span>
  );
}
