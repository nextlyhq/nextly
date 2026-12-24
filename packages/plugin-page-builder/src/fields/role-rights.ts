/**
 * What a role may change in the page editor: the Page Builder's own
 * permissions, one per kind of change, each a switch an administrator turns
 * on or off in the role editor.
 *
 * A switch only narrows. Every check a change was asked before still applies
 * (the collection's `update`, and for publishing its `publish`), and each
 * switch is one more: editing code also needs the site settings permission
 * it always needed, editing the design system also needs `update-site-style`.
 * That is what lets an upgrade grant every switch to every role that may
 * update a document with a Page Builder field, so nobody can do less, or
 * more, than before until an administrator turns one off.
 *
 * Publishing is not one of them: it is each collection's own Can publish
 * level, which core holds on every path a page goes live by.
 *
 * One table, read by the declarations, the server's judgement and the
 * refusal's words, so adding a switch is one entry.
 *
 * @module fields/role-rights
 */
import { PAGE_EDIT_KINDS, type PageEditKind } from "@nextlyhq/blocks-engine";
import type { PermissionHolding, PluginPermission } from "@nextlyhq/plugin-sdk";
// The errors entry, not the SDK's root: the site style's storage, which the
// admin bundles, reads this module, and the root loads server-only code.
import { NextlyError } from "nextly/errors";

import { SITE_STYLE_SLUG } from "../site-style-slug";

import { BLOCKS_TYPE } from "./blocks-type";

/** One switch: its permission, and how the role editor and a refusal name it. */
export interface RoleRight {
  readonly action: string;
  readonly resource: string;
  /** Its name in the role editor and in a refusal. */
  readonly label: string;
  /** The one line the role editor shows under it. */
  readonly description: string;
  /** True where the admin should warn before granting it. */
  readonly danger?: boolean;
}

/** One of the switches, by the right it grants. */
export type RoleRightName =
  | "content"
  | "structure"
  | "layout"
  | "customValues"
  | "designSystem"
  | "code";

/** The switches, by the right each grants, in the order the role editor lists them. */
export const ROLE_RIGHTS: Readonly<Record<RoleRightName, RoleRight>> = {
  content: {
    action: "edit",
    resource: "page-builder-content",
    label: "Change words, images and links",
    description:
      "Edit the text, images and links blocks hold, and pick from the site's block styles and named values.",
  },
  structure: {
    action: "edit",
    resource: "page-builder-structure",
    label: "Build with approved sections and components",
    description:
      "Add, move, duplicate and remove blocks, and place the site's sections and components.",
  },
  layout: {
    action: "edit",
    resource: "page-builder-layout",
    label: "Change layout and spacing",
    description:
      "Change how blocks are laid out, sized, spaced and shown on each device.",
  },
  customValues: {
    action: "use",
    resource: "page-builder-custom-values",
    label: "Use custom values",
    description:
      "Type a value of your own where the site offers named ones, such as a color or a size.",
  },
  designSystem: {
    action: "edit",
    resource: "page-builder-design-system",
    label: "Edit the design system",
    description:
      "Change the site's colors, fonts, spacing scale and shared styles in Design. Also needs Site style: Can edit.",
  },
  code: {
    action: "edit",
    resource: "page-builder-code",
    label: "Edit code",
    description:
      "Add custom CSS to blocks and code to pages. Also needs Manage page builder site settings.",
    // What it lets a role write runs in every visitor's browser.
    danger: true,
  },
};

/** The right each kind of change a write makes asks for. */
export const RIGHT_FOR_KIND: Readonly<Record<PageEditKind, RoleRightName>> = {
  content: "content",
  structure: "structure",
  layout: "layout",
  customValues: "customValues",
  code: "code",
};

/** The heading the switches sit under in the Page Builder's section. */
const ROLE_RIGHTS_GROUP = "Page editor";

/**
 * Who gets every switch when it first appears: each role that may create or
 * update a document with a Page Builder field, so an upgrade takes nothing
 * away. Creating is named too: a role that may only create such documents
 * filled them before the switches existed, and still does.
 */
const HELD_BY_EDITORS: readonly PermissionHolding[] = [
  { action: "update", fieldType: BLOCKS_TYPE },
  { action: "create", fieldType: BLOCKS_TYPE },
];

/**
 * And the design switch, to each role that may change the site's design
 * (`update-site-style`), which needs it beside that permission from now on.
 * The Single's slug as the plugin declares it: a host that renames the Single
 * grants it to the holders of the renamed one by hand.
 */
const HELD_BY_DESIGNERS: readonly PermissionHolding[] = [
  { action: "update", resource: SITE_STYLE_SLUG },
];

/**
 * The preset roles a switch may name, as `PluginPermission.presets` types
 * them; this module reads the errors entry, so the union is spelled here
 * rather than imported.
 */
type PresetSlug = "admin" | "editor" | "author";

/**
 * The presets every switch but the design system's is opened to: the roles
 * that write a page's content. None is named `manage` or `publish`, which an
 * Author never takes.
 */
const WRITER_PRESETS: readonly PresetSlug[] = ["admin", "editor", "author"];

/**
 * The design switch's presets: Admin and Editor, so a new Author holds no
 * switch and reads Design read-only. An author writes content, and one
 * design change affects every page at once — the reach the Author preset
 * claims for itself, "minus the actions that change what the public sees".
 * A role that holds the switch keeps it across the seeding that drops it
 * from the Author preset (`keepWhenPresetsDropIt`), so an Author role from
 * before the change keeps the design system it had, while a new install's
 * Author — which never held it — reads Design read-only.
 */
const DESIGN_PRESETS: readonly PresetSlug[] = ["admin", "editor"];

/**
 * The switches as the plugin declares them, re-applied to the preset roles
 * at every seeding; Viewer none, the design switch Admin and Editor only,
 * kept by whoever holds it.
 */
export const ROLE_RIGHT_DECLARATIONS: readonly PluginPermission[] =
  Object.values(ROLE_RIGHTS).map(right => ({
    action: right.action,
    resource: right.resource,
    label: right.label,
    description: right.description,
    group: ROLE_RIGHTS_GROUP,
    ...(right.danger === true ? { danger: true } : {}),
    presets:
      right === ROLE_RIGHTS.designSystem ? DESIGN_PRESETS : WRITER_PRESETS,
    grantOnCreationToHoldersOf:
      right === ROLE_RIGHTS.designSystem
        ? [...HELD_BY_EDITORS, ...HELD_BY_DESIGNERS]
        : HELD_BY_EDITORS,
    // The design switch is the one the presets drop from an Author: whoever
    // holds it keeps it, so an upgrade takes nothing away.
    ...(right === ROLE_RIGHTS.designSystem
      ? { keepWhenPresetsDropIt: true }
      : {}),
  }));

/** The permission slug of a switch, as a role holds it (`edit-page-builder-layout`). */
export function roleRightSlug(right: RoleRightName): string {
  const { action, resource } = ROLE_RIGHTS[right];
  return `${action}-${resource}`;
}

/**
 * The kinds of change a holder of the switches `holds` answers yes to may
 * make: each kind whose switch it holds, the switch the server's judgement
 * asks for that kind (`RIGHT_FOR_KIND`). The editor hands this to its shell,
 * so a control is held exactly where a save would be refused.
 */
export function allowedEditKinds(
  holds: (slug: string) => boolean
): Set<PageEditKind> {
  return new Set(
    PAGE_EDIT_KINDS.filter(kind => holds(roleRightSlug(RIGHT_FOR_KIND[kind])))
  );
}

/** The issue code a change refused for a missing switch carries. */
export const ROLE_RIGHT_REFUSED = "PAGE_BUILDER_RIGHT_REFUSED";

/**
 * What a person refused for missing switches is told: each switch by the
 * name the role editor shows, so an administrator finds it there.
 */
export function roleRightRefusal(
  label: string,
  missing: readonly RoleRightName[]
): string {
  const names = missing.map(right => `"${ROLE_RIGHTS[right].label}"`);
  const listed =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${label}: this change needs ${listed}, which your role doesn't have.`;
}

/** Who a route asks: the caller a plugin route is handed. */
interface RightsCaller {
  can(action: string, resource: string): Promise<boolean>;
}

/**
 * Refuse a caller without the role's "Edit the design system" switch, asked
 * by every route that changes the site's design after the permission it
 * declares (`update-site-style`), before anything is read or written.
 */
export async function assertDesignSystemRight(
  caller: RightsCaller | null
): Promise<void> {
  const { action, resource, label } = ROLE_RIGHTS.designSystem;
  if (caller !== null && (await caller.can(action, resource))) return;
  throw new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `This change needs "${label}", which your role doesn't have.`,
    logContext: { reason: "design-without-design-system-switch" },
  });
}

/**
 * The site-style Single's update rule: whoever holds `update-site-style`
 * also needs the "Edit the design system" switch, on every door to the
 * Single (its REST route, the Direct API), as the routes above ask it.
 */
export function holdsDesignSystemRight({
  permissions,
}: {
  readonly permissions: readonly string[];
}): boolean {
  return permissions.includes(roleRightSlug("designSystem"));
}

/**
 * A route handler that asks the design switch first ({@link
 * assertDesignSystemRight}), for a route that changes the site's design.
 */
export function withDesignSystemRight<
  Ctx extends { readonly caller: RightsCaller | null },
>(
  handler: (req: Request, ctx: Ctx) => Promise<Response>
): (req: Request, ctx: Ctx) => Promise<Response> {
  return async (req, ctx) => {
    await assertDesignSystemRight(ctx.caller);
    return handler(req, ctx);
  };
}
