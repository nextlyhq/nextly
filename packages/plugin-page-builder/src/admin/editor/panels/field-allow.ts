/**
 * What the editor offers in a blocks field that names the blocks it accepts
 * (`blocks({ blocks: { allow } })`): exactly what its save accepts.
 *
 * The save judges every node of the document, at any depth, against the
 * field's allow-list (`fields/blocks-validator`). The editor offering a block,
 * a placed component or a saved section the list refuses would let an author
 * build a page the save then refuses, so the Add panel, the in-place picker
 * and the editor's search offer from what these answer. The list is read by
 * the engine's one reading of an allow-list (`slotAdmits`), so `core/*` means
 * here what it means on save: every `core/` block, and no placed component,
 * whose type is the engine's own `nextly/component-instance`.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/panels/field-allow
 */
import {
  COMPONENT_INSTANCE_TYPE,
  slotAdmits,
  walkNodes,
  type AnyBlockDefinition,
} from "@nextlyhq/blocks-engine";
import type { SavedPattern } from "@nextlyhq/builder";
import { createContext, useContext, type Context } from "react";

/** A field's allow-list, or undefined where it names none (every block). */
export type FieldAllow = readonly string[] | undefined;

/** The allow-list of the field being edited, for the panels that offer. */
export const FieldAllowContext: Context<FieldAllow> =
  createContext<FieldAllow>(undefined);

/** The allow-list of the field being edited. */
export function useFieldAllow(): FieldAllow {
  return useContext(FieldAllowContext);
}

/**
 * The blocks of `palette` the field accepts, or undefined where it names no
 * list, so the panel keeps its own palette (every registered block).
 */
export function allowedPalette(
  allow: FieldAllow,
  palette: readonly AnyBlockDefinition[]
): readonly AnyBlockDefinition[] | undefined {
  if (allow === undefined) return undefined;
  return palette.filter(definition => slotAdmits(allow, definition.name));
}

/** Whether the field accepts placed components. */
export function admitsComponents(allow: FieldAllow): boolean {
  return allow === undefined || slotAdmits(allow, COMPONENT_INSTANCE_TYPE);
}

/**
 * The saved sections among `patterns` whose every block, nested ones
 * included, the field accepts: inserted, each is a copy of its blocks, judged
 * on save as any other block is.
 */
export function patternsAdmitted(
  allow: FieldAllow,
  patterns: readonly SavedPattern[]
): readonly SavedPattern[] {
  if (allow === undefined) return patterns;
  return patterns.filter(pattern => {
    const nodes = pattern.document?.nodes;
    if (!Array.isArray(nodes)) return true;
    let admitted = true;
    walkNodes(nodes, node => {
      if (typeof node.type === "string" && !slotAdmits(allow, node.type)) {
        admitted = false;
      }
    });
    return admitted;
  });
}
