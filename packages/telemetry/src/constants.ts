// Centralized constants. The endpoint ships inside the bundled CLIs, so a
// change to it requires a release; the ingest service behind it holds the
// PostHog project tokens, so a project can change without one.
export const TELEMETRY_ENDPOINT = "https://telemetry.nextlyhq.com/";

// The name and suffix `nextlySettingsFolder()` builds the person's
// Nextly settings folder from: the folder `conf` picks for projectName
// "nextly" with its default "nodejs" suffix, where the consent file has always
// lived. The suffix is stated so the folder can't move with a conf release.
// ~/.config/nextly-nodejs (Linux), ~/Library/Preferences/nextly-nodejs
// (macOS), %APPDATA%\nextly-nodejs\Config (Windows).
export const CONF_PROJECT_NAME = "nextly";
export const CONF_PROJECT_SUFFIX = "nodejs";
