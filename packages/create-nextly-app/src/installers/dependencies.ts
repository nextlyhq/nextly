import path from "path";

import { execa } from "execa";
import fs from "fs-extra";

import {
  EXACT_FLAG,
  isNextlyPackage,
  type NextlySource,
} from "../lib/nextly-release";
import type { Host } from "../plan/values";
import type {
  DatabaseConfig,
  PackageManager,
  ProjectInfo,
  ProjectType,
} from "../types";
import {
  CONFIG_TOOLING_DEV_DEPENDENCIES,
  FORM_BUILDER_PACKAGES,
  hostingDependencies,
  NATIVE_BUILD_DEPENDENCIES,
  projectUsesFormBuilder,
} from "../utils/template";

import { approveNativeBuilds } from "./native-build-approvals";
import { recordLaunchingPackageManager } from "./package-manager-field";

const INSTALL_COMMANDS: Record<PackageManager, string[]> = {
  npm: ["npm", "install"],
  yarn: ["yarn", "add"],
  pnpm: ["pnpm", "add"],
  bun: ["bun", "add"],
};

/** Each manager's spelling of "add these as dev dependencies". */
const DEV_INSTALL_COMMANDS: Record<PackageManager, string[]> = {
  npm: ["npm", "install", "--save-dev"],
  yarn: ["yarn", "add", "--dev"],
  pnpm: ["pnpm", "add", "--save-dev"],
  bun: ["bun", "add", "--dev"],
};

/** `pnpm --version` in the app, or undefined when it cannot be read. */
async function readPnpmVersion(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execa("pnpm", ["--version"], { cwd });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs one install command in an existing app. When it fails, the error names
 * the exact command, so the person can run it themselves and read the package
 * manager's own reason, and says how to finish once it succeeds.
 */
async function runInstall(
  [cmd, ...args]: string[],
  packages: string[],
  cwd: string
): Promise<void> {
  try {
    await execa(cmd, [...args, ...packages], { cwd });
  } catch (error) {
    const command = [cmd, ...args, ...packages].join(" ");
    const reason =
      (error as { shortMessage?: string }).shortMessage ??
      (error as Error).message;
    throw new Error(
      `Installing Nextly's packages failed.\n\n${reason}\n\n` +
        `Run this in the project to see why:\n  ${command}\n` +
        `then run create-nextly-app again.`,
      { cause: error }
    );
  }
}

/**
 * Core Nextly packages that are always installed.
 * @nextlyhq/ui is a peer dependency of admin (externalized from admin bundle).
 * @tanstack/react-query is externalized from admin to avoid duplicate instances.
 * lucide-react is a peer dependency of @nextlyhq/ui, so it must exist in the
 * consumer project rather than only inside admin's own tree.
 */
const CORE_PACKAGES = [
  "nextly",
  "@nextlyhq/admin",
  "@nextlyhq/adapter-drizzle",
  "@nextlyhq/ui",
  "@tanstack/react-query",
  "lucide-react",
];

/**
 * All database adapter packages. When using yalc (file: links), Turbopack
 * resolves the nextly package as local code rather than as an external
 * node_module, so `serverExternalPackages` doesn't prevent it from trying
 * to resolve conditional dynamic imports for all adapter packages.
 * Installing all adapters avoids "Module not found" errors at dev time.
 */
const ALL_ADAPTER_PACKAGES = [
  "@nextlyhq/adapter-postgres",
  "@nextlyhq/adapter-mysql",
  "@nextlyhq/adapter-sqlite",
];

/**
 * Plugin packages added only for templates that register the plugin in their
 * `nextly.config.ts`, read from the same list `generatePackageJson`
 * (template.ts) uses: both paths scaffold the same project, the only
 * difference is whether deps resolve from npm or yalc. The existing-project
 * install path generates a blank-equivalent config, so it never needs these.
 */
function templatePluginPackages(
  projectType: ProjectType | undefined
): string[] {
  return projectType && projectUsesFormBuilder(projectType)
    ? [...FORM_BUILDER_PACKAGES]
    : [];
}

/**
 * Get all packages that need to be installed for a given configuration.
 * Storage is not included - local disk is the default and needs no extra package.
 */
function getPackagesToInstall(database: DatabaseConfig): string[] {
  return [...CORE_PACKAGES, database.adapter];
}

/** The Nextly packages adding Nextly to an existing app installs. */
export function nextlyPackagesToInstall(database: DatabaseConfig): string[] {
  return getPackagesToInstall(database).filter(isNextlyPackage);
}

/**
 * Install Nextly and database adapter dependencies.
 * Spinners are managed by the caller.
 *
 * @param isFreshProject - When true, package.json already has all deps from
 *   copyTemplate(), so we just run `<pm> install` instead of adding packages.
 * @returns lines saying what was changed in the project's own settings, for
 *   the caller to show once its spinner stops.
 */
export async function installDependencies(
  cwd: string,
  projectInfo: ProjectInfo,
  database: DatabaseConfig,
  /** Where Nextly's packages come from; see NextlySource. */
  source: NextlySource,
  isFreshProject: boolean = false,
  projectType?: ProjectType,
  /** `--package-manager` named the installer: pin its own version. */
  packageManagerSelected: boolean = false,
  /**
   * Where the site will run. An existing app gets the packages that host
   * needs added; a fresh scaffold already declares them in its package.json.
   */
  host?: Host
): Promise<string[]> {
  const pm = projectInfo.packageManager;
  const pluginPackages = templatePluginPackages(projectType);
  const useYalc = source.kind === "yalc";

  if (!isFreshProject) {
    return installIntoExistingApp(
      cwd,
      pm,
      database,
      source,
      pluginPackages,
      packageManagerSelected,
      host
    );
  }

  if (useYalc) {
    // Yalc mode: @nextlyhq/* packages were omitted from package.json by
    // generatePackageJson(useYalc: true). Install npm-only deps first,
    // then layer yalc packages on top. Include ALL adapter packages because
    // yalc file: links cause Turbopack to resolve conditional dynamic imports.
    // A plugin scaffold imports @nextlyhq/plugin-sdk directly, so it is linked
    // too; otherwise the local packages would run against the published SDK.
    const yalcPackages = freshYalcPackages(projectType);

    // Step 1: Install non-@nextlyhq packages
    await execa(pm, ["install"], { cwd });

    // Step 2: Add @nextlyhq/* packages from local yalc store
    for (const pkg of yalcPackages) {
      await execa("yalc", ["add", pkg], { cwd });
    }

    // Step 3: Install again to resolve yalc transitive dependencies
    await execa(pm, ["install"], { cwd });
  } else {
    // Plain install - all deps are already in package.json
    await execa(pm, ["install"], { cwd });
  }
  // A fresh scaffold's settings are written whole by the template, so there
  // is nothing in the project's own files to report.
  return [];
}

/**
 * The packages a new project takes from the local yalc store: Nextly's own,
 * every adapter (yalc file: links cause Turbopack to resolve conditional
 * dynamic imports), the template's plugins, and the plugin SDK for a plugin
 * scaffold, which imports it directly.
 */
function freshYalcPackages(projectType: ProjectType | undefined): string[] {
  return [
    ...new Set([
      "nextly",
      "@nextlyhq/admin",
      "@nextlyhq/ui",
      "@nextlyhq/adapter-drizzle",
      ...ALL_ADAPTER_PACKAGES,
      ...templatePluginPackages(projectType),
      ...(projectType === "plugin" ? ["@nextlyhq/plugin-sdk"] : []),
    ]),
  ];
}

/**
 * A new project that joined the workspace it sits inside: its native builds
 * approved in the workspace's settings, in the form its manager and that
 * manager's version read (the root's workspace file or package.json, as for
 * an existing member app), then the workspace installed from its root, which
 * installs and links the project with the rest. Its own folder holds no
 * workspace file, so an install there would run without the root's settings.
 * Returns what changed in the root's settings, for the caller to show.
 */
export async function installFromWorkspaceRoot(
  appDir: string,
  root: string,
  pm: PackageManager,
  /** Where Nextly's packages come from; a yalc source adds them in the project, between two root installs. */
  source: NextlySource,
  projectType: ProjectType | undefined
): Promise<string[]> {
  // At the root explicitly: the install below runs there, and only its
  // settings decide which builds it allows.
  // The scaffold's whole set, as its own workspace file would have listed
  // them: its template brings `unrs-resolver` with its ESLint setup too, and
  // pnpm 11 refuses an install while one is unapproved.
  const notes = await approveNativeBuilds(
    root,
    pm,
    pm === "pnpm" ? await readPnpmVersion(root) : undefined,
    NATIVE_BUILD_DEPENDENCIES
  );
  // Recursive for pnpm, so a root whose `recursiveInstall` is off still
  // installs the member it just took in; npm and Bun install every member.
  const rootInstall = pm === "pnpm" ? ["install", "--recursive"] : ["install"];
  try {
    await execa(pm, rootInstall, { cwd: root });
    // A yalc source's package.json leaves Nextly's packages out, as a fresh
    // scaffold's does: they are added from the local store in the project,
    // then the root installs again to resolve what they bring.
    if (source.kind === "yalc") {
      for (const pkg of freshYalcPackages(projectType)) {
        await execa("yalc", ["add", pkg], { cwd: appDir });
      }
      await execa(pm, rootInstall, { cwd: root });
    }
  } catch (error) {
    // The approvals were written before the install, so a failed one says
    // what changed in the root as well as why it stopped.
    if (notes.length === 0) throw error;
    throw new Error(`${(error as Error).message}\n\n${notes.join("\n")}`, {
      cause: error,
    });
  }
  return notes;
}

/**
 * Existing project: add Nextly's packages to its package.json, plus the dev
 * dependencies reading `nextly.config.ts` needs, which a fresh scaffold writes
 * into its package.json and nothing else installs: `nextly` takes esbuild only
 * as an optional peer. The packages the chosen host needs are added too, by
 * the same rule a fresh scaffold's package.json is written from.
 *
 * On pnpm and Bun, the native packages' install scripts are approved first:
 * pnpm 11 and later refuse an install while one is unapproved, and Bun skips
 * it, which left the SQLite driver without its compiled binding.
 */
async function installIntoExistingApp(
  cwd: string,
  pm: PackageManager,
  database: DatabaseConfig,
  source: NextlySource,
  pluginPackages: string[],
  packageManagerSelected: boolean,
  host: Host | undefined
): Promise<string[]> {
  // First, so the pnpm version the approvals read and the version that
  // installs are the one recorded.
  const recorded = await recordLaunchingPackageManager(cwd, pm, {
    selected: packageManagerSelected,
  });
  const notes = [
    ...(recorded
      ? [
          `Set packageManager to ${recorded} in package.json, the version that ran this, so Corepack installs with it.`,
        ]
      : []),
    ...(await approveNativeBuilds(
      cwd,
      pm,
      pm === "pnpm" ? await readPnpmVersion(cwd) : undefined
    )),
  ];
  try {
    await installPackages(cwd, pm, database, source, pluginPackages, host);
  } catch (error) {
    // The notes are printed after a successful install, so a failed one
    // carries them: a version-scoped rule the app kept is what makes pnpm
    // stop, and the note says what to do then.
    if (notes.length === 0) throw error;
    throw new Error(`${(error as Error).message}\n\n${notes.join("\n")}`, {
      cause: error,
    });
  }
  return notes;
}

async function installPackages(
  cwd: string,
  pm: PackageManager,
  database: DatabaseConfig,
  source: NextlySource,
  pluginPackages: string[],
  host: Host | undefined
): Promise<void> {
  const allPackages = getPackagesToInstall(database);
  if (source.kind === "yalc") {
    await installWithYalc(cwd, pm, allPackages, pluginPackages);
  } else {
    // The others first: they include peers Nextly's packages require
    // (@nextlyhq/ui needs lucide-react), and pnpm with auto-install-peers off
    // and strict-peer-dependencies on refuses an add whose required peers
    // are not there yet. They go in a command of their own, at what the
    // registry has, so the exact flag below never pins them.
    const others = allPackages.filter(pkg => !isNextlyPackage(pkg));
    if (others.length > 0) {
      await runInstall(INSTALL_COMMANDS[pm], others, cwd);
    }
    // Nextly's packages at the release, recorded exactly as a new project
    // declares them: npm records `nextly@X` as `^X` unless told not to, and a
    // range would float to a later release. On the alpha line, the tag.
    const release = source.kind === "release";
    const spec = release ? source.cliVersion : "alpha";
    await runInstall(
      [...INSTALL_COMMANDS[pm], ...(release ? [EXACT_FLAG[pm]] : [])],
      allPackages.filter(isNextlyPackage).map(pkg => `${pkg}@${spec}`),
      cwd
    );
  }
  const tooling = await notYetDeclared(cwd, CONFIG_TOOLING_DEV_DEPENDENCIES);
  if (tooling.length > 0) {
    await runInstall(DEV_INSTALL_COMMANDS[pm], tooling, cwd);
  }
  // What the host needs, from the rule a fresh scaffold's package.json reads,
  // as regular dependencies: a function loads them at run time. One the app
  // already declares stays at the version it chose.
  const hosting = await notYetDeclared(
    cwd,
    Object.entries(hostingDependencies(host, database.type)).map(
      ([name, range]) => `${name}@${range}`
    )
  );
  if (hosting.length > 0) {
    await runInstall(INSTALL_COMMANDS[pm], hosting, cwd);
  }
}

/**
 * The specifiers whose package the app's package.json does not declare yet.
 * One it declares stays as the app wrote it: an app that runs migrations on
 * boot keeps esbuild in `dependencies`, and a `--save-dev` install would move
 * it to `devDependencies`, which a production install omits.
 */
async function notYetDeclared(
  cwd: string,
  specifiers: readonly string[]
): Promise<string[]> {
  const declared = new Set<string>();
  try {
    const pkg = (await fs.readJson(path.join(cwd, "package.json"))) as Record<
      string,
      unknown
    >;
    for (const field of DEPENDENCY_FIELDS) {
      const deps = pkg[field];
      if (deps && typeof deps === "object") {
        for (const name of Object.keys(deps)) declared.add(name);
      }
    }
  } catch {
    // No readable package.json: nothing is declared, so everything is added.
  }
  return specifiers.filter(spec => !declared.has(packageName(spec)));
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/** `esbuild@^0.28.1` → `esbuild`; `@scope/pkg@1` → `@scope/pkg`. */
const packageName = (specifier: string): string => {
  const at = specifier.lastIndexOf("@");
  return at > 0 ? specifier.slice(0, at) : specifier;
};

async function installWithYalc(
  cwd: string,
  pm: PackageManager,
  allPackages: string[],
  pluginPackages: string[]
): Promise<void> {
  const yalcPackages = [
    ...new Set([
      "nextly",
      "@nextlyhq/admin",
      "@nextlyhq/ui",
      "@nextlyhq/adapter-drizzle",
      ...ALL_ADAPTER_PACKAGES,
      ...pluginPackages,
    ]),
  ];

  // Everything else in the install set comes from npm, not the yalc store:
  // @tanstack/react-query and lucide-react are externalised from the admin
  // bundle and peer-required by @nextlyhq/ui, so `yalc add` would never
  // provide them and the peers would stay unresolved.
  const registryPackages = allPackages.filter(
    pkg => !yalcPackages.includes(pkg)
  );

  if (registryPackages.length > 0) {
    await runInstall(INSTALL_COMMANDS[pm], registryPackages, cwd);
  }

  for (const pkg of yalcPackages) {
    await execa("yalc", ["add", pkg], { cwd });
  }

  await execa(pm, ["install"], { cwd });
}
