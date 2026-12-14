"use client";

/**
 * "Style guide" in the Design panel's header: opens the site's whole kit on
 * the canvas, and closes it again, pressed while it is open.
 *
 * @module style-guide/style-guide-button
 */

import { TooltipProvider } from "@nextlyhq/ui";
import { BookOpen } from "lucide-react";
import * as React from "react";

import { STYLE_GUIDE_WORDS } from "../glossary/editor-words";
import { ChromeTooltip } from "../shared/chrome-tooltip";

import { useStyleGuide } from "./style-guide-state";

/** @experimental Settles with the Design panel's header. */
export function StyleGuideButton(): React.JSX.Element {
  const { open, setOpen } = useStyleGuide();
  return (
    // Its own provider, as the panel's ⋯ has: a host may draw the panel
    // outside the editor's.
    <TooltipProvider delayDuration={300}>
      <ChromeTooltip content={STYLE_GUIDE_WORDS.open}>
        <button
          type="button"
          aria-pressed={open}
          data-style-guide-toggle=""
          onClick={() => setOpen(!open)}
          className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap text-[color:var(--nx-builder-text-muted)] hover:bg-[color-mix(in_oklch,var(--nx-builder-text)_8%,transparent)] hover:text-[color:var(--nx-builder-text)] focus-visible:ring-2 focus-visible:ring-[color:var(--nx-builder-accent)] focus-visible:outline-none aria-pressed:bg-[color-mix(in_oklch,var(--nx-builder-text)_8%,transparent)] aria-pressed:text-[color:var(--nx-builder-text)] aria-pressed:shadow-[inset_0_0_0_1px_var(--nx-builder-border)]"
        >
          <BookOpen aria-hidden="true" size={14} />
          {STYLE_GUIDE_WORDS.title}
        </button>
      </ChromeTooltip>
    </TooltipProvider>
  );
}
