import { createConsentStore } from "../consent.js";

// The machine's own usage-data setting, read and written through the one
// store `nextly telemetry enable | disable | reset` use (the user's config
// folder), so the installer and the CLI agree on one answer per machine.

export interface MachineStoreOptions {
  /** For tests: the folder that holds the store instead of the user's. */
  cwd?: string;
}

export interface MachineUsage {
  /** The machine's own setting; the guard reads it as a person's "no". */
  enabled: boolean;
  /** The machine's random id, sent as the event's id by the tools. */
  anonymousId: string;
  /**
   * The highest notice version shown on this machine: 0 when none was, 1
   * when only the first notice was, which had no version of its own.
   */
  noticeVersion: number;
}

function storeOf(opts: MachineStoreOptions) {
  return createConsentStore(opts.cwd ? { cwd: opts.cwd } : {});
}

export function readMachineUsage(opts: MachineStoreOptions = {}): MachineUsage {
  const state = storeOf(opts).load();
  return {
    enabled: state.enabled,
    anonymousId: state.anonymousId,
    noticeVersion: state.noticeVersion ?? (state.notifiedAt === null ? 0 : 1),
  };
}

/**
 * Saves "off" on this machine, as `nextly telemetry disable` does: what the
 * installer calls when a person turns usage data off for its run. Sends
 * nothing.
 */
export function saveMachineUsageOff(opts: MachineStoreOptions = {}): void {
  storeOf(opts).setEnabled(false);
}

/** Saves "on" on this machine, as `nextly telemetry enable` does. Sends nothing. */
export function saveMachineUsageOn(opts: MachineStoreOptions = {}): void {
  storeOf(opts).setEnabled(true);
}

/**
 * Starts this machine's setting afresh, as `nextly telemetry reset` does: a
 * new random machine id, usage data on, and no notice shown yet, so the next
 * run that sends shows it again. Sends nothing.
 */
export function resetMachineUsage(opts: MachineStoreOptions = {}): void {
  storeOf(opts).reset();
}

/** Records that the notice of `version` was shown on this machine. */
export function markMachineNoticeShown(
  version: number,
  opts: MachineStoreOptions = {}
): void {
  storeOf(opts).markNoticeShown(version);
}
