/**
 * That the component a field NAMES is a component the admin can FIND.
 *
 * The blocks field declares its control as a specifier string
 * (`BLOCKS_FIELD_COMPONENT`), and the admin resolves that string through the
 * component registry at render time. Nothing type-checks the link, because a
 * string is not a reference: the field compiles, the entry builds, the suite
 * passes, and the field renders as an empty group carrying its label and
 * nothing else — in the admin, at the moment an author opens the form.
 *
 * That is not hypothetical. This entry was once rewritten to export the
 * component without registering it, and every existing test stayed green while
 * every blocks field in the product rendered blank.
 *
 * The two declarations cannot be collapsed into one: the field lives in the
 * Node-safe "." bundle and the component only exists behind this entry's client
 * boundary, so importing the constant there would pull React into the
 * isomorphic bundle. Since the duplication is forced, this asserts the two
 * agree.
 *
 * @module admin/registration.test
 */
import { describe, expect, it, vi } from "vitest";

import {
  ENTRY_DESIGN_SECTION_COMPONENT,
  TEMPLATE_DELETE_COMPONENT,
  TEMPLATE_DESIGN_DETAILS_COMPONENT,
  TEMPLATE_OWN_DESIGNS_COMPONENT,
} from "../builder-view";
import { USE_AS_FIELD_COMPONENT } from "../collections/components";
import {
  TEMPLATE_ADDRESS_FIELD_COMPONENT,
  TEMPLATE_COLLECTION_FIELD_COMPONENT,
} from "../collections/templates";
import { BLOCKS_TYPE } from "../fields/blocks-type";
import { BLOCKS_FIELD_COMPONENT } from "../fields/blocksField";
import { PAGE_BUILDER_PAGES } from "../overview/admin-panel";

// Captured rather than reconstructed. The assertion is about what this module
// ACTUALLY registers on load, so a test that rebuilt the map from its own
// literal would keep passing after the real call stopped happening — which is
// precisely the defect this file exists to catch.
const registered: Record<string, unknown> = {};
const companions: { fieldType: string; companion: unknown }[] = [];
vi.mock("@nextlyhq/plugin-sdk/admin", async () => ({
  // The host's font table, which the real entry re-exports from core.
  WEB_FONT_FORMATS: (await import("nextly/config")).WEB_FONT_FORMATS,
  registerComponents: (map: Record<string, unknown>) => {
    Object.assign(registered, map);
  },
  // The companions the entry registers, by field type, captured as drawn.
  registerFieldTypeCompanion: (fieldType: string, companion: unknown) => {
    companions.push({ fieldType, companion });
  },
  // The list actions and the import bar the entry also registers; their own
  // behaviour is tested beside them.
  registerRowAction: () => undefined,
  // The Design column's provider on every list, and its place after Status.
  registerColumns: () => undefined,
  transformColumns: () => undefined,
  writePluginRoute: () => Promise.resolve(undefined),
  isApiError: () => false,
  navigateTo: () => undefined,
}));

describe("the admin entry's component registration", () => {
  // Both cases `await import("./index")`, so their cost is dominated by
  // TRANSFORMING that module graph rather than by the assertions, which run in
  // roughly 300ms locally. The graph is this package's whole client entry, and
  // in CI it is transformed cold while parallel workers compete for the same
  // machine — so the budget scales with the runner's load rather than with
  // anything either test controls. Vitest's 5s default was never chosen for
  // that shape and timed out on five separate branches in one morning. Stated
  // explicitly, so a loaded runner reads as a loaded runner rather than as this
  // registration breaking.
  const IMPORT_GRAPH_BUDGET_MS = 30_000;

  it(
    "still exports the old Reuse marks, which no list draws, so a component map generated before builds",
    async () => {
      const entry = await import("./index");
      expect(entry.LinkedMarkCell).toBeTypeOf("function");
      expect(entry.CopyMarkCell).toBeTypeOf("function");
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "draws the publish questions' companions for every document with a blocks field",
    async () => {
      await import("./index");

      // Registered for the blocks type alone, once each: the components
      // question and the design changes question, drawn by the editor for
      // every document holding a blocks field, whether the field is drawn.
      expect(companions.map(({ fieldType }) => fieldType)).toEqual([
        BLOCKS_TYPE,
        BLOCKS_TYPE,
      ]);
      expect(new Set(companions.map(({ companion }) => companion)).size).toBe(
        2
      );
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "registers the exact specifier the blocks field declares",
    async () => {
      // Imported for its side effect, after the mock is in place.
      await import("./index");

      // The specifier, not merely "something was registered" — a map with one
      // unrelated entry satisfies a count and leaves the field unresolvable.
      expect(Object.keys(registered)).toContain(BLOCKS_FIELD_COMPONENT);
      expect(registered[BLOCKS_FIELD_COMPONENT]).toBeTypeOf("function");
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "registers the own-design components the plugin's declarations name",
    async () => {
      await import("./index");

      // Declared by specifier in the plugin's admin contributions, so a
      // missing registration would leave the Design section, the template's
      // own designs and its delete with nothing to draw.
      for (const path of [
        ENTRY_DESIGN_SECTION_COMPONENT,
        TEMPLATE_OWN_DESIGNS_COMPONENT,
        TEMPLATE_DESIGN_DETAILS_COMPONENT,
        TEMPLATE_DELETE_COMPONENT,
      ]) {
        expect(registered[path], path).toBeTypeOf("function");
      }
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "registers the component of every admin page the plugin declares",
    async () => {
      await import("./index");
      // Read from the declaration, so a page added there without its
      // component here fails: its route would draw nothing.
      const paths = PAGE_BUILDER_PAGES.map(page => page.component);
      expect(paths.length).toBeGreaterThan(1);
      for (const path of paths) {
        expect(registered[path], path).toBeTypeOf("function");
      }
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "registers the cell of every column the plugin declares on a list",
    async () => {
      await import("./index");
      // Read from the plugin's own contributions, so a column declared
      // without its cell registered here fails: its cells would draw the
      // fallback on every row.
      const { pageBuilder } = await import("../plugin");
      const cells = (pageBuilder().contributes?.admin?.contributions ?? [])
        .filter(contribution => contribution.kind === "column")
        .map(contribution =>
          "component" in contribution ? contribution.component : undefined
        );
      // The libraries' two Reuse cells, the Components list's Site default
      // mark and the Pages list's homepage badge.
      expect(cells.length).toBe(4);
      for (const path of cells) {
        expect(registered[path ?? ""], path).toBeTypeOf("function");
      }
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "registers the component of every block the plugin adds to a list",
    async () => {
      await import("./index");
      // Read from the plugin's own contributions, so a block declared
      // without its component registered here draws the fallback.
      const { pageBuilder } = await import("../plugin");
      const blocks = (pageBuilder().contributes?.admin?.contributions ?? [])
        .filter(contribution => contribution.kind === "block")
        .map(contribution =>
          "component" in contribution ? contribution.component : undefined
        );
      // The Components list's tabs, and its "New ▾".
      expect(blocks.length).toBe(2);
      for (const path of blocks) {
        expect(registered[path ?? ""], path).toBeTypeOf("function");
      }
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "registers the exact specifier a component's Use as declares",
    async () => {
      await import("./index");
      expect(registered[USE_AS_FIELD_COMPONENT]).toBeTypeOf("function");
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "registers the exact specifiers the template address and collection fields declare",
    async () => {
      await import("./index");
      expect(registered[TEMPLATE_ADDRESS_FIELD_COMPONENT]).toBeTypeOf(
        "function"
      );
      expect(registered[TEMPLATE_COLLECTION_FIELD_COMPONENT]).toBeTypeOf(
        "function"
      );
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "registers nothing it does not export, so no specifier dangles",
    async () => {
      await import("./index");
      const entry = await import("./index");

      // Every registered path must name an export of this module. A registration
      // pointing at a component that was deleted resolves to `undefined` and
      // renders blank, which is the same failure from the other direction.
      for (const path of Object.keys(registered)) {
        const name = path.split("#")[1];
        expect(name, `${path} has no #ComponentName`).toBeTruthy();
        expect(
          entry,
          `${path} names an export this module does not have`
        ).toHaveProperty(name as string);
      }
    },
    IMPORT_GRAPH_BUDGET_MS
  );

  it(
    "exports the function the generated component map hands block modules to",
    async () => {
      // The map names this entry and this function by string (core's codegen,
      // `PAGE_BUILDER_ADMIN_MODULE` and `BLOCK_EDITOR_REGISTRAR`), since core
      // may not depend on this package. Renamed here alone, every site whose
      // plugins contribute blocks would fail to build its admin.
      const entry: Record<string, unknown> = await import("./index");
      expect(entry.registerBlockEditorModules).toBeTypeOf("function");
    },
    IMPORT_GRAPH_BUDGET_MS
  );
});
