/**
 * The two ready-made client roles: "Content editor" and "Page builder".
 *
 * Each is an Editor narrowed, kept in step with the site's Editor at every
 * start (`basedOn`), so it edits every collection the Editor edits, one
 * opened to the Editor later included, and publishes as the Editor does
 * (each collection's own Can publish level). What each leaves out:
 *
 * - both: the page editor's "Change layout and spacing", "Use custom values",
 *   "Edit the design system" and "Edit code" switches; every change to the
 *   designer's pieces (sections, components, header & footer sets,
 *   templates) and to the site's Design, settings and code, which they still
 *   read, so they can place a section and pick the site's styles and named
 *   values; and deleting media, which would break every page using it.
 * - Content editor also: "Build with approved sections and components", and
 *   making or deleting pages: a page it made could hold no blocks.
 *
 * Built in, so an administrator changes one by copying it, and a release can
 * correct them. Never given to anyone: an administrator assigns them.
 *
 * @module client-roles
 */
import type { PluginRole } from "@nextlyhq/plugin-sdk";

import { COMPONENTS_SLUG } from "./collections/components";
import { LAYOUTS_SLUG } from "./collections/layouts";
import { PAGES_SLUG } from "./collections/pages";
import { PATTERNS_SLUG } from "./collections/patterns";
import { TEMPLATES_SLUG } from "./collections/templates";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./default-layout/settings-single";
import { ROLE_RIGHTS, type RoleRightName } from "./fields/role-rights";
import { SITE_CODE_SLUG } from "./site-code/storage";
import { SITE_STYLE_SLUG } from "./site-style-storage";

/** The Content editor's role slug. */
export const CONTENT_EDITOR_ROLE = "content-editor";

/** The Page builder's role slug. */
export const PAGE_BUILDER_ROLE = "page-builder";

/** The switches neither client role holds. */
const DESIGNER_RIGHTS: readonly RoleRightName[] = [
  "layout",
  "customValues",
  "designSystem",
  "code",
];

/** A switch's permission resource, as an exclusion names it. */
const rightResource = (right: RoleRightName) => ({
  resource: ROLE_RIGHTS[right].resource,
});

/**
 * The designer's pieces and the site's own settings: read, never changed.
 * `hostStore` is a component store of the host's own, where the site keeps
 * components in a collection of its own.
 */
function readOnlyResources(hostStore: string | undefined): string[] {
  return [
    PATTERNS_SLUG,
    COMPONENTS_SLUG,
    ...(hostStore === undefined ? [] : [hostStore]),
    LAYOUTS_SLUG,
    TEMPLATES_SLUG,
    SITE_STYLE_SLUG,
    PAGE_BUILDER_SETTINGS_SLUG,
    SITE_CODE_SLUG,
  ];
}

/** What both roles leave out of the Editor, and the reads they keep. */
function clientBase(hostStore: string | undefined): {
  without: NonNullable<PluginRole["without"]>;
  permissionSlugs: string[];
} {
  const readOnly = readOnlyResources(hostStore);
  return {
    without: [
      ...DESIGNER_RIGHTS.map(rightResource),
      ...readOnly.map(resource => ({ resource })),
      // Emptying the media trash is deleting for good.
      { resource: "media", actions: ["delete", "empty"] },
    ],
    // Every action on those is left out above; their read comes back here.
    permissionSlugs: readOnly.map(resource => `read-${resource}`),
  };
}

/**
 * The two client roles the plugin declares, for a site whose components are
 * kept in `hostStore` where that is a collection of the host's own.
 */
export function clientRoles(hostStore: string | undefined): PluginRole[] {
  const base = clientBase(hostStore);
  return [
    {
      slug: CONTENT_EDITOR_ROLE,
      name: "Content editor",
      description:
        "Change words, images and links on pages, edit entries and publish. Can't add or move blocks, or change the page's design.",
      level: 35,
      basedOn: "editor",
      without: [
        ...base.without,
        rightResource("structure"),
        // The trash's two go with deleting.
        {
          resource: PAGES_SLUG,
          actions: ["create", "delete", "restore", "empty"],
        },
      ],
      permissionSlugs: base.permissionSlugs,
    },
    {
      slug: PAGE_BUILDER_ROLE,
      name: "Page builder",
      description:
        "Build pages from the site's approved sections and components, edit entries and publish. Uses the site's spacing steps; can't change the design system or code.",
      level: 40,
      basedOn: "editor",
      without: base.without,
      permissionSlugs: base.permissionSlugs,
    },
  ];
}
