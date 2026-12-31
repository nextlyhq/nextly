#!/usr/bin/env node

/**
 * Build CSS Script
 *
 * Emits the package's three CSS entry points:
 *   - dist/theme.css  — the raw design-system source (tokens, @theme inline,
 *     @custom-variant, base reset) for consumers that compile Tailwind
 *     themselves against the token contract.
 *   - dist/styles.css — Tailwind + theme + this package's component utilities,
 *     pre-compiled and minified, so a consumer can drop it in with no setup.
 *     NOT scoped: tokens land on `:root` / `.dark` and Tailwind's preflight
 *     applies document-wide, which is what a greenfield app wants.
 *   - dist/styles.scoped.css — the same sheet with every rule confined to
 *     `.nextly-ui`. Preflight resets `html`/`body`/`*`, so the unscoped sheet
 *     restyles a host application that only wanted a few components; this
 *     variant normalises inside the wrapper and leaves the rest of the page
 *     untouched. Components still get the preflight they are designed against,
 *     which dropping preflight altogether would not give them.
 */

import { execFileSync } from "child_process";

import {
  confineVariantClasses,
  scopeCss,
  findUnscopedRules,
  namespaceInternalProperties,
  prefixKeyframes,
} from "@nextlyhq/admin-css";
import fs from "fs";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const themeSource = path.join(rootDir, "src/styles/theme.css");
const stylesInput = path.join(rootDir, "src/styles/index.css");
const outputDir = path.join(rootDir, "dist");
const themeOutput = path.join(outputDir, "theme.css");
const stylesOutput = path.join(outputDir, "styles.css");
const scopedOutput = path.join(outputDir, "styles.scoped.css");

/** Wrapper class a consumer puts on the subtree that should be styled. */
const UI_SCOPE = ".nextly-ui";
/** Namespace for animation names, which CSS resolves globally. */
const KEYFRAME_PREFIX = "nx-";

/**
 * The Tailwind CLI's own file, run with this Node. Through `npx` it needs a
 * shell, which on Windows looked for the CLI beside the package instead of in
 * its node_modules.
 */
const require = createRequire(import.meta.url);
const tailwindManifest = require.resolve("@tailwindcss/cli/package.json");
const tailwindCli = path.join(
  path.dirname(tailwindManifest),
  require(tailwindManifest).bin.tailwindcss
);

/** Compile `input` to `output` with the Tailwind CLI, from the package root. */
function compileTailwind(input, output, ...flags) {
  execFileSync(
    process.execPath,
    [tailwindCli, "-i", input, "-o", output, ...flags],
    { cwd: rootDir, stdio: "inherit" }
  );
}

if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true });
}

try {
  // Ship the raw theme source untouched for source consumers.
  console.log("🎨 Copying theme.css...");
  fs.copyFileSync(themeSource, themeOutput);

  // Compile + minify the pre-compiled bundle.
  console.log("📦 Compiling styles.css with Tailwind...");
  compileTailwind(stylesInput, stylesOutput, "--minify");

  // Scope for embedded use. The scoper is line-based, so it has to run on
  // unminified CSS — minified output puts the whole sheet on one line — which
  // is why this compiles again rather than reusing the minified bundle.
  console.log("🔒 Scoping styles for embedded use...");
  const unminified = path.join(outputDir, "styles.unscoped.tmp.css");
  const scopedTemp = path.join(outputDir, "styles.scoped.tmp.css");
  compileTailwind(stylesInput, unminified);

  // dist/ is published, so an intermediate left behind by a failed build would
  // ship. Every exit path from here clears them, including the leak bail-out —
  // which throws rather than calling process.exit, because process.exit does
  // not unwind the stack and would skip the cleanup entirely.
  try {
    // Selector scoping alone leaves three things global. `@keyframes` names
    // resolve document-wide, and this sheet defines `spin`, `pulse` and
    // `fade-in`, which a host page may well define too. Variants like `dark:`
    // and `group-*:` reach for an ancestor class the rule does not own, so a
    // host `<html class="dark">` would flip the utilities while the tokens,
    // declared on the wrapper, stayed light. And `@property` registrations
    // apply to the whole document, redefining the semantics of any `--tw-*` the
    // host uses itself.
    const scoped = namespaceInternalProperties(
      prefixKeyframes(
        confineVariantClasses(
          scopeCss(fs.readFileSync(unminified, "utf8"), UI_SCOPE),
          UI_SCOPE
        ),
        KEYFRAME_PREFIX
      ),
      KEYFRAME_PREFIX
    );
    const leaks = findUnscopedRules(scoped, UI_SCOPE);
    if (leaks.length > 0) {
      throw new Error(
        `${leaks.length} rule(s) escaped ${UI_SCOPE}:\n  ` +
          leaks.slice(0, 5).join("\n  ")
      );
    }
    fs.writeFileSync(scopedTemp, scoped);
    compileTailwind(scopedTemp, scopedOutput, "--minify");
  } finally {
    fs.rmSync(unminified, { force: true });
    fs.rmSync(scopedTemp, { force: true });
  }

  const sizeKB = (fs.statSync(stylesOutput).size / 1024).toFixed(2);
  console.log(`✅ CSS built (styles.css ${sizeKB} KB)`);
  console.log(`   Output: ${themeOutput}`);
  console.log(`   Output: ${stylesOutput}`);
  console.log(`   Output: ${scopedOutput}`);
} catch (error) {
  console.error("❌ Failed to build CSS:", error.message);
  process.exit(1);
}
