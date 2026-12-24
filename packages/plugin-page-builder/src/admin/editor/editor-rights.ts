"use client";

/**
 * The kinds of change the person editing may make, read once from their
 * role's Page Builder switches and handed to the shell (`allowedEdits`).
 *
 * The same switches, through the same table, the server's judgement asks a
 * page write for (`allowedEditKinds`), so the editor holds a control exactly
 * where a save would be refused, and no control asks for a permission itself.
 * A role holding every switch is handed nothing, and edits as it always did.
 *
 * @module admin/editor/editor-rights
 */
import { PAGE_EDIT_KINDS } from "@nextlyhq/blocks-engine";
import {
  DESIGN_SYSTEM_RIGHT_WORDS,
  type EditorAllowedEdits,
} from "@nextlyhq/builder/shell";
import { useCan } from "@nextlyhq/plugin-sdk/client";
import { createContext, useMemo, type Context } from "react";

import { allowedEditKinds, roleRightSlug } from "../../fields/role-rights";

/** The kinds the person may make, or `undefined` where they may make every one. */
export function useEditorAllowedEdits(): EditorAllowedEdits {
  // One ask per switch a page write is judged by, in a fixed order.
  const content = useCan(roleRightSlug("content"));
  const structure = useCan(roleRightSlug("structure"));
  const layout = useCan(roleRightSlug("layout"));
  const customValues = useCan(roleRightSlug("customValues"));
  const code = useCan(roleRightSlug("code"));
  return useMemo(() => {
    const held = new Map([
      [roleRightSlug("content"), content],
      [roleRightSlug("structure"), structure],
      [roleRightSlug("layout"), layout],
      [roleRightSlug("customValues"), customValues],
      [roleRightSlug("code"), code],
    ]);
    const kinds = allowedEditKinds(slug => held.get(slug) === true);
    return kinds.size === PAGE_EDIT_KINDS.length ? undefined : kinds;
  }, [content, structure, layout, customValues, code]);
}

/**
 * Whether the person may change the site's design here: `update-site-style`,
 * and the role's "Edit the design system" switch, which narrows it, as every
 * route that changes the design asks (`assertDesignSystemRight`). One answer
 * for every Design control the editor draws.
 */
export function useMayChangeDesign(): boolean {
  const mayUpdate = useCan("update-site-style");
  const holdsSwitch = useCan(roleRightSlug("designSystem"));
  return mayUpdate && holdsSwitch;
}

/**
 * Why the Design panel is read-only for a person who may update the site's
 * style but whose role lacks the design switch, or `undefined` otherwise:
 * one without `update-site-style` sees it read-only as before.
 */
export function useDesignHeldForRole(): string | undefined {
  const mayUpdate = useCan("update-site-style");
  const holdsSwitch = useCan(roleRightSlug("designSystem"));
  return mayUpdate && !holdsSwitch ? DESIGN_SYSTEM_RIGHT_WORDS : undefined;
}

/**
 * Why the Design panel is read-only for the person's role, read once by the
 * editor (`useDesignHeldForRole`) and provided around it, for the panel to
 * say under its title. `undefined` outside an editor, and where nothing
 * holds the panel for the role.
 */
export const DesignHeldForRoleContext: Context<string | undefined> =
  createContext<string | undefined>(undefined);
