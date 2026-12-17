"use client";

/**
 * A headed part of the page's settings in the right panel ("Search results",
 * "Publishing"), folded and opened from its heading.
 *
 * @module admin/editor/page-settings/panel-section
 */
import type { GroupFolds } from "@nextlyhq/builder/shell";
import { ChevronDown } from "lucide-react";
import {
  createContext,
  useContext,
  useId,
  type Context,
  type JSX,
  type ReactNode,
} from "react";

import { useGroupFolds } from "../shared/group-folds";

/**
 * Which parts are folded, held by the right panel: the page's settings are
 * drawn afresh each time the selection clears, and a part folded before stays
 * folded while the editor is open.
 */
export const PanelFoldsContext: Context<GroupFolds | null> =
  createContext<GroupFolds | null>(null);

export function PanelSection({
  heading,
  children,
}: {
  /** The part's name, which also names its fold. */
  heading: string;
  children: ReactNode;
}): JSX.Element {
  const id = useId();
  // Outside the right panel, folds of the part's own.
  const own = useGroupFolds(undefined);
  const { folded, onFold } = useContext(PanelFoldsContext) ?? own;
  const open = !folded.has(heading);
  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="nx-pb-doc-settings__section"
    >
      <h3 className="nx-pb-doc-settings__section-heading">
        <button
          type="button"
          id={`${id}-heading`}
          aria-expanded={open}
          aria-controls={`${id}-body`}
          className="nx-pb-doc-settings__fold"
          onClick={() => onFold(heading, open)}
        >
          {heading}
          <ChevronDown
            aria-hidden="true"
            className="nx-pb-setting__icon nx-pb-setting__icon--small nx-pb-doc-settings__chevron"
          />
        </button>
      </h3>
      <div id={`${id}-body`} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
