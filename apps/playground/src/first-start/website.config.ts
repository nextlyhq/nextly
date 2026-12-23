/**
 * The configuration a new project made with the Website start has once its
 * installer has added the start's default features, each through `nextly
 * plugins add`: the Page Builder, SEO and Forms, in that order, over the
 * Blank start's empty configuration.
 *
 * Copied into a scratch project as its `nextly.config.ts` by
 * `first-start.integration.test.ts`, which runs that project's first start.
 *
 * @module first-start/website.config
 */
import { formBuilderPlugin } from "@nextlyhq/plugin-form-builder";
import { pageBuilder } from "@nextlyhq/plugin-page-builder";
import { seoPlugin } from "@nextlyhq/plugin-seo";
import { defineConfig } from "nextly/config";

export default defineConfig({
  collections: [],
  singles: [],
  plugins: [pageBuilder(), seoPlugin(), formBuilderPlugin],
});
