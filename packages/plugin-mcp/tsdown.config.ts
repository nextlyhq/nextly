import { defineConfig } from "tsdown";

export default defineConfig({
  // Three Node-safe entries, and the admin's. The root is the AI-app door, a request handler, so
  // nothing there couples to `next` or `react`: a headless deployment exposes
  // the same tools as one running the admin panel. `stdio/index` is the local
  // server `nextly mcp` loads, published as `./stdio`; it imports no
  // `@nextlyhq/plugin-sdk`, so it loads in a project that has none.
  // `next/index` is what a Next.js site's two `/.well-known` route files call,
  // published as `./next`; it takes and gives plain requests and imports
  // neither `next` nor the plugin. `admin/index` is the browser's: the page on
  // which a person allows an AI app, published as `./admin`, which imports
  // nothing of the other three's (`src/admin/client-boundary.test.ts`).
  entry: {
    index: "src/index.ts",
    "admin/index": "src/admin/index.ts",
    "stdio/index": "src/stdio/index.ts",
    "next/index": "src/next/index.ts",
  },
  format: ["esm"],
  // `.js` and `.d.ts`, the names the exports map already publishes.
  fixedExtension: false,
  // Declarations without a type check: `check-types` is the type check.
  // oxc writes the declarations from the source's own annotations
  // (`isolatedDeclarations` in tsconfig.json). Named rather than left to the
  // plugin's choice, which picks `tsc` (or `tsgo` under TypeScript 7) without
  // saying so when the flag is off.
  dts: { generator: "oxc", sourcemap: false },
  clean: true,
  sourcemap: true,
  minify: false,
  target: "es2022",
});
