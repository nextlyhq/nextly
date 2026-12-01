"use client";

/**
 * Where the style guide takes the canvas's place: over the canvas's region
 * while the guide is open, with the canvas kept drawn underneath, hidden and
 * out of reach, so closing the guide brings back the page as it was: the
 * same block selected, the same scroll, the same device.
 *
 * Hidden rather than unmounted: the canvas keeps its frame laid out at the
 * device's width, which the guide's samples are drawn like, and nothing the
 * host holds inside it is lost. What listens on the page's behalf (the
 * block clipboard) is told the page is not active meanwhile, so nothing
 * done in the guide reaches the hidden page.
 *
 * @module style-guide/style-guide-stage
 */

import * as React from "react";

import { ShellActiveContext, useShellIsActive } from "../shell/shell-active";

import { useStyleGuide } from "./style-guide-state";
import { StyleGuideView } from "./style-guide-view";

/** The canvas while the guide is open: drawn, but neither seen nor reached. */
const GIVEN_WAY: React.CSSProperties = { visibility: "hidden" };

export function StyleGuideStage({
  children,
}: {
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const { open } = useStyleGuide();
  // The page's own listeners (its clipboard's cut and paste among them) stand
  // down while the guide has its place, as they do while the editor is.
  const active = useShellIsActive();
  return (
    <>
      {/* No box of its own, so the canvas lays out as it did without it. */}
      <div
        className="contents"
        data-style-guide-behind={open ? "" : undefined}
        style={open ? GIVEN_WAY : undefined}
        inert={open}
        aria-hidden={open ? true : undefined}
      >
        <ShellActiveContext.Provider value={active && !open}>
          {children}
        </ShellActiveContext.Provider>
      </div>
      {open ? <StyleGuideView /> : null}
    </>
  );
}
