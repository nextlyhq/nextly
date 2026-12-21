"use client";

/**
 * Lends the Style tab's Width and Max width fields what picking one of the
 * site's widths writes (`named-width`), read from the edited block or style,
 * its devices and its parent, and the name of the width holding it now, for
 * the line under Width.
 *
 * Around the sections rather than in each field, since the fields are drawn
 * in different sections and one reading answers both.
 *
 * @module named-width-picks
 */
import * as React from "react";

import { useCanvasTokenMode } from "../../canvas/prefers-dark";
import { isWidth } from "../../panels/design/widths";
import { layoutAddress } from "../../styles/plain-layout";
import { variableFor } from "../../styles/style-colour";
import { readStyleValue } from "../../styles/style-values";

import {
  planNamedWidth,
  widthHeldInMax,
  type NamedWidthWrite,
  type WidthPlaceReading,
} from "./named-width";
import { HeldWidthName } from "./named-width-line";
import { useLayoutTiers } from "./plain-layout-controls";
import { ParentArrangementContext } from "./plain-parent-controls";
import {
  StyleTargetContext,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";
import {
  fieldStyles,
  StepsForContext,
  type StepsFor,
} from "./style-field-target";

/** The fields inside pick the site's widths by the rule of `named-width`. */
export function NamedWidthPicks({
  surroundings,
  children,
}: {
  surroundings: StyleFieldSurroundings;
  children: React.ReactNode;
}): React.JSX.Element {
  const { editor, nodeId, state, breakpoint, tokens } = surroundings;
  const target = React.useContext(StyleTargetContext);
  const layout = React.useContext(ParentArrangementContext);
  const tiers = useLayoutTiers(surroundings);
  const mode = useCanvasTokenMode();
  const { styles } = fieldStyles(target, editor, nodeId);
  const variable = (identity: string) => variableFor(identity, tokens, mode);
  const reading: WidthPlaceReading = {
    tiers,
    editing: breakpoint,
    // A shared style is worn under any parent, and a block whose parent isn't
    // known is read the same way.
    parent: target.kind === "shared" ? "flow" : (layout?.arrangement ?? "flow"),
    maxWidthAt: device =>
      readStyleValue(styles, {
        state,
        breakpoint: device,
        property: "maxWidth",
        path: [],
      }),
    isWidth: identity => {
      const found = variable(identity);
      return found !== undefined && isWidth(found);
    },
  };
  const stepsFor: StepsFor = (address, value) => {
    if (address.path.length > 0) return undefined;
    const field = fieldOf(address.property);
    return field === undefined
      ? undefined
      : planNamedWidth(field, value, reading)?.map(write => ({
          address: {
            state: address.state,
            breakpoint: write.device,
            ...addressOf(write.property),
          },
          value: write.value,
        }));
  };
  const held = widthHeldInMax(reading);
  return (
    <StepsForContext.Provider value={stepsFor}>
      <HeldWidthName.Provider
        value={held === undefined ? undefined : variable(held)?.label}
      >
        {children}
      </HeldWidthName.Provider>
    </StepsForContext.Provider>
  );
}

/** The field a property is, where a site width picked in it is planned. */
function fieldOf(property: string): "width" | "maxWidth" | undefined {
  return property === "width" || property === "maxWidth" ? property : undefined;
}

/** Where a planned value is stored. */
function addressOf(property: NamedWidthWrite["property"]): {
  property: string;
  path: string[];
} {
  return property === "maxWidth"
    ? { property, path: [] }
    : layoutAddress(property);
}
