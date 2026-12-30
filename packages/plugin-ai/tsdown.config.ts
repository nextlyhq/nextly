import { defineConfig } from "tsdown";

export default defineConfig({
  // Two entries. The root is Node-only: the plugin, its options and the
  // provider helpers, so the admin's bundle never sees the AI SDK the
  // providers are built on. `admin` carries the AI settings pages, client
  // modules the root never imports and that import nothing of the root's
  // (`src/admin/client-boundary.test.ts`).
  entry: ["src/index.ts", "src/admin/client/index.ts"],
  format: ["esm"],
  // `.js` and `.d.ts`, the names the exports map already publishes.
  fixedExtension: false,
  // Declarations without a type check: `check-types` is the type check.
  // oxc writes the declarations from the source's own annotations
  // (`isolatedDeclarations` in tsconfig.json), so no AI SDK type can slip into
  // them unannotated.
  dts: { generator: "oxc", sourcemap: false },
  clean: true,
  sourcemap: true,
  minify: false,
  target: "es2022",
});
