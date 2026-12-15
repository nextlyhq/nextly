"use client";

/**
 * The help every builder panel draws the same way: an ⓘ beside its title
 * that opens a few sentences of background, the one short line under the
 * title where the panel needs one, and an empty state that says what is
 * missing and offers a button that does the first step.
 *
 * The ⓘ opens on a click, not a hover, so a keyboard, a touch and a screen
 * reader reach it as a pointer does: a button that opens a small popup, which
 * Escape, a click outside or a second press closes. It holds nothing an
 * author needs to finish a task; that stays on the panel.
 *
 * @module panels/panel-help
 */
import { Button, Popover, PopoverTrigger } from "@nextlyhq/ui";
import { Info } from "lucide-react";
import * as React from "react";

import type { ToolbarActionId } from "../canvas/toolbar-actions";
import {
  PANEL_EMPTY_WORDS,
  type PanelHelp,
} from "../glossary/panel-help-words";
import { BuilderPopoverContent } from "../popups/builder-popover";
import type { SharedBlockVerbs } from "../shell/keyboard-actions-options";

/** The ⓘ beside a panel's title, or a section's heading, and what it opens. */
export function PanelInfo({ help }: { help: PanelHelp }): React.JSX.Element {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="nx-panel-info" aria-label={help.about}>
          <Info aria-hidden="true" size={14} />
        </button>
      </PopoverTrigger>
      <BuilderPopoverContent
        align="start"
        aria-label={help.about}
        className="nx-panel-info__popup"
      >
        <p>{help.info}</p>
      </BuilderPopoverContent>
    </Popover>
  );
}

/**
 * A panel's title with its ⓘ, and the one line under it where the panel has
 * one. The title keeps the panel's own heading class, so it sits where it did.
 */
export function PanelHead({
  title,
  className,
  help,
}: {
  /** The heading's content: the panel's name, and any mark beside it. */
  title: React.ReactNode;
  /** The heading's own class, so it sits where the panel's heading did. */
  className: string;
  help: PanelHelp;
}): React.JSX.Element {
  return (
    <>
      <div className="nx-panel-head">
        <h2 className={className}>{title}</h2>
        <PanelInfo help={help} />
      </div>
      {help.line === undefined ? null : (
        <p className="nx-panel-head__line">{help.line}</p>
      )}
    </>
  );
}

/** A button an empty state offers: its words, and what it does. */
export interface PanelAction {
  readonly label: string;
  readonly run: () => void;
}

/**
 * A panel with nothing in it yet: what it has none of, how the first one is
 * made where that takes more than the button, and the button that starts it.
 */
export function PanelEmpty({
  kind,
  title,
  line,
  action,
}: {
  /** Which panel's empty state, for styling and tests: `data-empty`. */
  kind: string;
  title: string;
  line?: string | undefined;
  action?: PanelAction | undefined;
}): React.JSX.Element {
  return (
    <div className="nx-panel-empty" data-empty={kind}>
      <p className="nx-panel-empty__title">{title}</p>
      {line === undefined ? null : (
        <p className="nx-panel-empty__line">{line}</p>
      )}
      {action === undefined ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="nx-panel-empty__action"
          onClick={action.run}
        >
          {action.label}
        </Button>
      )}
    </div>
  );
}

/**
 * What a host hands a panel whose first step needs a block chosen first:
 * the block verbs the toolbar and the menus share, and a way to open Layers.
 */
export interface FirstStepHost {
  /** The verbs for the selection, as the toolbar and Layers' menu offer them. */
  readonly verbs?: SharedBlockVerbs;
  /** Opens Layers, where a block is chosen. */
  readonly openLayers?: () => void;
}

/**
 * The button that does a first step made from the selection: the verb itself
 * ("Turn into component…") while the selection may take it, which opens the
 * same dialog the menu does; otherwise Open Layers, where a block is chosen.
 * None where the host gives neither.
 */
export function firstStepOf(
  host: FirstStepHost | undefined,
  verbId: ToolbarActionId
): PanelAction | undefined {
  const verbs = host?.verbs;
  const verb = verbs?.actions.find(action => action.id === verbId);
  if (verbs !== undefined && verb?.enabled === true) {
    return { label: verb.label, run: () => verbs.run(verbId) };
  }
  const openLayers = host?.openLayers;
  return openLayers === undefined
    ? undefined
    : { label: PANEL_EMPTY_WORDS.openLayers, run: openLayers };
}
