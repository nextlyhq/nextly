/**
 * Every part sign-in is served with: the recorder this package ships, and the
 * others standing in for the real ones. For the suites that need what a site
 * is given with sign-in and don't sign anyone in; `sign-in-install.ts` has the
 * ones a whole sign-in runs on.
 */
import { connectionRecorder } from "../../connections/recorder";
import type { SignInParts } from "../../oauth/sign-in/parts";

const notHere = async (): Promise<never> => {
  throw new Error("no suite that uses these parts signs anyone in");
};

export const EVERY_PART: SignInParts = {
  recorder: connectionRecorder,
  aiAccess: notHere,
  mayConnect: notHere,
  consentPage: "/admin/connect-ai-app",
  fetchDocument: notHere,
  storageHosts: () => [],
  doorTakesPasses: true,
  passKeepsCeiling: true,
};

/** The site's own listing of the plugin, which core asks for with sign-in. */
export const LISTED: { rawSql: string[]; aiAppPasses: string[] } = {
  rawSql: [],
  aiAppPasses: ["@nextlyhq/plugin-mcp"],
};
