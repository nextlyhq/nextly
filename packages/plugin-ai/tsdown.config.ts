import { defineConfig } from "tsdown";

export default defineConfig({
  // One entry, Node-only: the plugin, its options and the provider helpers.
  // Nothing here reaches a browser, so the admin's bundle never sees the AI
  // SDK the providers are built on.
  entry: ["src/index.ts"],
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
