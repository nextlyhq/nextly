/**
 * What a look's controls read while it is edited on its own: the page's own
 * compile of one block of the look's type, carrying the values being
 * edited, so each empty field shows what a block wearing the look draws,
 * and from where.
 *
 * Compiled from the canvas's own render inputs, the ones the look's sample
 * is drawn from (`sampleRender`), with the look's working values laid into
 * the site's styles as the sample lays them (`sampleInputs`), through the
 * same trace the page's provenance is read from (`pageStyleTrace`).
 *
 * @module look-stand-in
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import type { PageStyleCascade } from "@nextlyhq/blocks-react";
import * as React from "react";

import {
  sampleInputs,
  standInBlock,
  type SampleEdit,
  type SampleRender,
} from "../specimen/sample-document";
import { pageStyleTrace } from "../styles/style-trace";

import type { StyleTarget } from "./style-inspector/style-target";

/** The stand-in block's id, which no document block can share. */
export const STAND_IN_ID = "nx-look-stand-in";

/**
 * The one block compiled for a look: of its type, as a new block is. A worn
 * look's working values are its own rather than worn as a class, so a value
 * set here reads as set here, and one set in another state as that state
 * ("Normal"), by the rules a block's own values are read by; a class and a
 * block's own values outrank the type's defaults alike. The type's own look
 * carries none: the compile lays it over the type's defaults, in their
 * tier, as it does for every block of the type, and values carried here
 * would outrank the defaults they are laid in.
 */
function standInDocument(edit: SampleEdit): BlockDocument {
  const block = standInBlock(edit.blockType, STAND_IN_ID);
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [edit.own ? block : { ...block, styles: edit.styles }],
  };
}

/**
 * The cascade the look's controls read, or `undefined` while the canvas's
 * render inputs or the look's values aren't known. Without the rules of any
 * class, since the stand-in wears none: the only one that could reach it is
 * the type's ★ look, which reaches blocks wearing no look, and a block
 * wearing the edited look is not one of them (nor is the type's own look,
 * which every other look is laid over).
 */
export function useStandInCascade(
  inputs: SampleRender | undefined,
  edit: SampleEdit | undefined
): PageStyleCascade | undefined {
  return React.useMemo(
    () =>
      inputs === undefined || edit === undefined
        ? undefined
        : standInCascade(inputs, edit),
    [inputs, edit]
  );
}

/** The stand-in compiled from the canvas's inputs, with no class's rules. */
function standInCascade(
  inputs: SampleRender,
  edit: SampleEdit
): PageStyleCascade | undefined {
  const { siteStyles, render } = sampleInputs(inputs, edit);
  const traced = pageStyleTrace(
    standInDocument(edit),
    render?.styleContext,
    siteStyles === false ? undefined : siteStyles,
    traceOptions(render)
  );
  if (traced === undefined) return undefined;
  return {
    ...traced,
    entries: traced.entries.filter(entry => entry.origin.kind !== "class"),
  };
}

/**
 * The rest of what the canvas compiles under, handed to the trace as the
 * canvas has it: its blocks, caps, components and fetch policy.
 */
function traceOptions(
  render: SampleRender["render"]
): NonNullable<Parameters<typeof pageStyleTrace>[3]> {
  const { blocks, limits, definitions, hostPolicy } = render ?? {};
  const remotePatterns = hostPolicy?.remotePatterns;
  return {
    ...(blocks === undefined ? {} : { blocks }),
    ...(limits === undefined ? {} : { limits }),
    ...(definitions === undefined ? {} : { definitions }),
    ...(remotePatterns === undefined ? {} : { remotePatterns }),
  };
}

/**
 * The look as its sample and stand-in are drawn: by id, with the values
 * being edited, one value per change of them, or `undefined` while the
 * look can't be read.
 */
export function useSampleEdit(
  look: Pick<SampleEdit, "id" | "blockType" | "own">,
  target: StyleTarget | undefined
): SampleEdit | undefined {
  const working = target?.kind === "shared" ? target.style.styles : undefined;
  const { id, blockType, own } = look;
  return React.useMemo(
    () =>
      working === undefined
        ? undefined
        : { id, blockType, own, styles: working },
    [id, blockType, own, working]
  );
}

/**
 * What the look's controls edit and read: the look, read over the stand-in
 * while it is compiled, so the stand-in's provenance is the look's; else
 * the look alone, with the page's cascade.
 */
export function overStandIn(
  target: StyleTarget,
  standIn: PageStyleCascade | undefined,
  own: boolean
): { target: StyleTarget; cascade?: PageStyleCascade } {
  if (standIn === undefined || target.kind !== "shared") return { target };
  return {
    target: { ...target, standIn: own ? "own" : "worn" },
    cascade: standIn,
  };
}
