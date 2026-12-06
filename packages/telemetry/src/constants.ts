// Centralized constants. The endpoint and token ship inside the bundled CLI,
// so changes require a release. The proxy at telemetry.nextlyhq.com is why
// we can rotate providers or tokens server-side without a CLI release.
export const TELEMETRY_ENDPOINT = "https://telemetry.nextlyhq.com/";

// Public PostHog project write token for the "Nextly CLI" project.
// Intentionally hard-coded; it is not a secret (PostHog project tokens are
// designed to be public, the same way NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is
// shipped in browser JS). Populated when the PostHog project is provisioned;
// stub value here so the package builds.
export const POSTHOG_TOKEN = "phc_Bt3mRoQE9ztCyb6etyvnaGb7hoCYZvhxydaWk9PxGmcX";

// Schema version on every event. Bump when we make breaking changes to the
// property shape of any event.
export const TELEMETRY_SCHEMA_VERSION = 1;

// The env-paths name and suffix `nextlySettingsFolder()` builds the person's
// Nextly settings folder from: the folder `conf` picks for projectName
// "nextly" with its default "nodejs" suffix, where the consent file has always
// lived. The suffix is stated so the folder can't move with a conf release.
// ~/.config/nextly-nodejs (Linux), ~/Library/Preferences/nextly-nodejs
// (macOS), %APPDATA%\nextly-nodejs\Config (Windows).
export const CONF_PROJECT_NAME = "nextly";
export const CONF_PROJECT_SUFFIX = "nodejs";

// Hard cap for shutdown flush in ms. A degraded network should never hang the CLI.
export const SHUTDOWN_TIMEOUT_MS = 2000;
