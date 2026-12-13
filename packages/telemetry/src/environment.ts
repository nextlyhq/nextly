import { arch as osArch, platform as osPlatform } from "os";

// What the installer and the CLI read about the machine they run on, each as
// one of the catalog's fixed values.

type OsName = "darwin" | "linux" | "win32" | "freebsd" | "other";
type ArchName = "arm64" | "x64" | "other";
type PackageManager = "pnpm" | "npm" | "yarn" | "bun" | "unknown";

export function detectOs(): OsName {
  const p = osPlatform();
  if (p === "darwin" || p === "linux" || p === "win32" || p === "freebsd")
    return p;
  return "other";
}

export function detectArch(): ArchName {
  const a = osArch();
  if (a === "arm64" || a === "x64") return a;
  return "other";
}

// npm, pnpm, yarn, bun all set npm_config_user_agent when invoking scripts.
// Example value: "pnpm/9.12.0 npm/? node/v22.11.0 darwin arm64"
export function detectPackageManager(
  env: NodeJS.ProcessEnv = process.env
): PackageManager {
  const ua = env.npm_config_user_agent ?? "";
  if (ua.startsWith("pnpm/")) return "pnpm";
  if (ua.startsWith("yarn/")) return "yarn";
  if (ua.startsWith("bun/")) return "bun";
  if (ua.startsWith("npm/")) return "npm";
  return "unknown";
}

const CI_ENV_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "TRAVIS",
  "JENKINS_URL",
  "BUILDKITE",
  "VERCEL",
  "NETLIFY",
  "RENDER",
] as const;

export function detectIsCi(env: NodeJS.ProcessEnv = process.env): boolean {
  return CI_ENV_VARS.some(key => {
    const v = env[key];
    return typeof v === "string" && v.length > 0 && v !== "0" && v !== "false";
  });
}
