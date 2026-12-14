import js from "@eslint/js";
import nextly from "@nextlyhq/eslint-plugin";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

/**
 * `nextly.configs.recommended` carries the design-token rules the Nextly admin
 * holds itself to: no fixed palette colours, no hardcoded colour literals, and
 * no inline `style` object that a class could have expressed. Admin UI that
 * follows them inherits light and dark mode and survives a retheme.
 *
 * Mark a genuine exception in place, with a reason, rather than switching a rule
 * off: `// design-lint-ok: <why>` on the line or the line above.
 *
 * Composed with ESLint's `defineConfig`, which replaces typescript-eslint's
 * deprecated `tseslint.config()`. It flattens each shared config, so none of
 * them needs spreading.
 */
export default defineConfig([
  globalIgnores(["dist", "dev/.next", "node_modules"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  nextly.configs.recommended,
  // One experimental SDK surface is adopted on purpose: `src/declaration.test.ts`
  // checks package.json's `nextly` key against the plugin's code with it. Listed
  // here so the rule still names any other experimental use; remove the entry
  // and that test if the plugin should depend on stable surfaces alone.
  {
    rules: {
      "@nextlyhq/no-experimental-sdk": [
        "warn",
        { allow: ["checkPluginPackageDeclaration"] },
      ],
    },
  },
]);
