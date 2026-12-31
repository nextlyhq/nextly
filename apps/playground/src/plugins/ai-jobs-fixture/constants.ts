/**
 * Client-free constants shared by the plugin definition (loaded in a Node
 * config context) and the admin component (loaded in the browser), so
 * `plugin.ts` never imports the client component.
 */

/** The plugin's name, which its page's address is made of. */
export const AI_JOBS_PLUGIN = "ai-jobs-fixture";

/** The component the fixture's page draws, as the admin registry names it. */
export const AI_JOBS_PAGE_COMPONENT = "playground/ai-jobs-fixture#Page";

/** The page's path under the plugin's namespace in the admin. */
export const AI_JOBS_PAGE = "images";
