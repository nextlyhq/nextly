/**
 * The codes a key test's failed check carries, each with a docs page. They
 * are Nextly's command-line error codes (the `ai` area of its error
 * registry), so the admin, the terminal and a script name the same code and
 * read the same page. Some are a run's own codes, since a key test meets the
 * same failures a run does (a budget with no room, a provider out of reach).
 */
export const AI_TEST_CODES = [
  "AI_KEY_REFUSED",
  "AI_KEY_MISSING",
  "AI_KEY_UNREADABLE",
  "AI_MODEL_UNKNOWN",
  "AI_MODEL_NO_ACCESS",
  "AI_RATE_LIMITED",
  "AI_PROVIDER_QUOTA_USED_UP",
  "AI_STRUCTURED_OUTPUT_UNSUPPORTED",
  "AI_VISION_UNSUPPORTED",
  "AI_PROVIDER_UNREACHABLE",
  "AI_PROVIDER_TIMED_OUT",
  "AI_PROVIDER_FAILED",
  "AI_PROVIDER_REFUSED",
  "AI_BUDGET_USED_UP",
  "AI_MODEL_NOT_PRICED",
] as const;

/** One of {@link AI_TEST_CODES}. */
export type AITestCode = (typeof AI_TEST_CODES)[number];

/** Where Nextly's error pages are published. */
const DOCS_BASE = "https://nextlyhq.com/docs/cli/errors/";

/**
 * A code's docs page, as the command line links it: `AI_KEY_REFUSED` is
 * `/docs/cli/errors/ai-key-refused`.
 */
export function docsPageOf(code: AITestCode): string {
  return `${DOCS_BASE}${code.toLowerCase().replace(/_/g, "-")}`;
}
