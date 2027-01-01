/**
 * A new project made inside a workspace: whether it joins the workspace's
 * list, and so where it installs.
 *
 * The person decides. Asked where someone can be (yes by default), told to
 * join by `--join-workspace`, or, with no one to ask, left out with the steps
 * to join printed, so a root file is never edited unasked. A folder the list
 * already names has joined. Yarn's workspaces are not joined yet: its
 * install from the root is not verified, so the steps are printed instead.
 */
import path from "path";

import fs from "fs-extra";

import { ui as p } from "../output/ui";
import type { PackageManager } from "../types";
import { NATIVE_BUILD_DEPENDENCIES } from "../utils/template";
import {
  addToWorkspace,
  JOINABLE_MANAGERS,
  turboNote,
  WorkspaceJoinRefused,
  workspaceEntry,
  workspaceJoinMessage,
  type EnclosingWorkspace,
} from "../utils/workspace";

/** What a project inside a workspace does next. */
export type WorkspaceOutcome =
  /** It is in the workspace's list: installed from the workspace's root. */
  | { joined: true; root: string }
  /** It stands apart: nothing installed, the steps to join printed. */
  | { joined: false };

/**
 * Decide, with the person, whether `targetDir` joins `workspace`, and edit
 * the list where it does. `canAsk` is false with no terminal or `--yes`;
 * `join` is `--join-workspace`, which joins without asking either way.
 */
export async function settleWorkspace(input: {
  targetDir: string;
  workspace: EnclosingWorkspace;
  manager: PackageManager;
  join: boolean;
  canAsk: boolean;
}): Promise<WorkspaceOutcome | "cancelled"> {
  const { targetDir, workspace, manager } = input;
  const note = await turboNote(workspace, targetDir);
  const outcome = await joinOrNot(input);
  if (outcome !== "cancelled" && note) p.log.info(note);
  if (outcome !== "cancelled" && !outcome.joined) {
    p.log.info(
      workspaceJoinMessage(
        targetDir,
        workspace,
        manager,
        NATIVE_BUILD_DEPENDENCIES
      )
    );
  }
  return outcome;
}

async function joinOrNot(input: {
  targetDir: string;
  workspace: EnclosingWorkspace;
  manager: PackageManager;
  join: boolean;
  canAsk: boolean;
}): Promise<WorkspaceOutcome | "cancelled"> {
  const { targetDir, workspace, manager } = input;
  if (!JOINABLE_MANAGERS.includes(manager)) return { joined: false };
  // A workspace file of the folder's own makes it a separate pnpm workspace,
  // whatever the root lists; pnpm would install and run it apart.
  const own = path.join(targetDir, "pnpm-workspace.yaml");
  if (manager === "pnpm" && (await fs.pathExists(own))) {
    p.log.warn(
      `${own} makes this folder a separate pnpm workspace, so it was not added to the one at ${workspace.dir}. To join, move its settings to ${path.join(workspace.dir, workspace.file)} and remove it.`
    );
    return { joined: false };
  }
  if (workspace.listed) return { joined: true, root: workspace.dir };
  const folder = workspaceEntry(targetDir, workspace);
  if (!input.join) {
    if (!input.canAsk) return { joined: false };
    const answer = await p.confirm({
      message: `Add "${folder}" to the workspace in ${workspace.file} at ${workspace.dir}, and install it from there?`,
      initialValue: true,
    });
    if (p.isCancel(answer)) return "cancelled";
    if (!answer) return { joined: false };
  }
  try {
    await addToWorkspace(targetDir, workspace);
  } catch (error) {
    // Left as it was: the steps to join by hand are printed next.
    if (!(error instanceof WorkspaceJoinRefused)) throw error;
    p.log.warn(error.message);
    return { joined: false };
  }
  p.log.info(`Added "${folder}" to the workspace's list in ${workspace.file}.`);
  return { joined: true, root: workspace.dir };
}

/**
 * Why `--package-manager` can't name `selected` here, or nothing when it can:
 * a project inside a workspace is installed with the workspace's manager,
 * whichever command started this one, so another is refused before anything
 * is written, with the command that works.
 */
export function workspaceManagerRefusal(
  workspace: EnclosingWorkspace | undefined,
  manager: PackageManager | undefined,
  selected: PackageManager | undefined
): string | undefined {
  if (!workspace || !manager || !selected || selected === manager) {
    return undefined;
  }
  const declared = path.join(workspace.dir, workspace.file);
  return (
    `This folder is inside a ${manager} workspace (${declared}), so it is installed with ${manager}, ` +
    `not ${selected}: a second manager in one workspace installs it apart from the rest. ` +
    `Run it again with --package-manager ${manager}, or without --package-manager.`
  );
}
