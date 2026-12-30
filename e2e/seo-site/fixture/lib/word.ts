/**
 * One word kept in a file beside the database, read through a cache of its own:
 * content of the site's that Nextly knows nothing of.
 */
import path from "node:path";

export const WORD_FILE = path.join(process.cwd(), "data", "word.txt");
export const WORD_TAG = "seo-site-word";
