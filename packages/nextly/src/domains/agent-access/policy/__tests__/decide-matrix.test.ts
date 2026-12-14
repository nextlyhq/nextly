/**
 * The policy's answer for every caller, door, environment, run level, AI
 * access level and lock, written out cell by cell: the table is the second,
 * independent statement of the rules, so a rule changed by accident moves a
 * cell and fails here.
 *
 * Every run in the table has no plan (no safety copy is asked about) and
 * effects that remove nothing and reach nothing outside; the safety copy,
 * the group and "can't be undone" have their own tests below.
 */
import { describe, expect, it } from "vitest";

import {
  DOORS,
  RISK_LEVELS,
  type Door,
  type OperationEffects,
  type RiskLevel,
} from "../../../../operations/definition";
import { AI_ACCESS_LEVELS, type AIAccessLevel } from "../../../ai/ai-contract";
import {
  BULK_NUMBER,
  POLICY_CALLERS,
  decide,
  type PolicyAnswer,
  type PolicyCaller,
  type PolicyEnvironment,
  type PolicyInput,
  type PolicyPlan,
} from "../policy";

/**
 * A cell's expected answer:
 * R run; P the approval page; OFF refused, AI access Off or locked;
 * CAP refused, above the level's cap; LOCAL refused, not a local database.
 */
type Cell = "R" | "P" | "OFF" | "CAP" | "LOCAL";

type Row = readonly [
  caller: PolicyCaller,
  door: Door,
  environment: PolicyEnvironment,
  aiAccess: AIAccessLevel,
  locked: boolean,
  read: Cell,
  draft: Cell,
  change: Cell,
  critical: Cell,
];

const ENVIRONMENTS: readonly PolicyEnvironment[] = [
  "local",
  "staging",
  "production",
  "unknown",
];

/**
 * The doors each caller comes through. The CLI on the person's machine comes
 * only through the `local` door, which takes no one else; every other caller
 * comes through the site's command door or the AI apps' door; the deploy door
 * takes none of them.
 */
const ON_DOOR: readonly (readonly [PolicyCaller, Door])[] = [
  ["local-cli", "local"],
  ["person-session", "site"],
  ["person-session", "chat"],
  ["cli-sign-in", "site"],
  ["cli-sign-in", "chat"],
  ["agent-pass", "site"],
  ["agent-pass", "chat"],
  ["ai-app", "site"],
  ["ai-app", "chat"],
  ["agent-key", "site"],
  ["agent-key", "chat"],
  ["api-key", "site"],
  ["api-key", "chat"],
];

// prettier-ignore
const TABLE: readonly Row[] = [
  // caller, door, environment, AI access, locked: read, draft, change, critical
  // local-cli through the local door
  ["local-cli", "local", "local", "off", false, "R", "R", "R", "R"],
  ["local-cli", "local", "local", "read-only", false, "R", "R", "R", "R"],
  ["local-cli", "local", "local", "drafts", false, "R", "R", "R", "R"],
  ["local-cli", "local", "local", "full", false, "R", "R", "R", "R"],
  ["local-cli", "local", "local", "off", true, "R", "R", "R", "R"],
  ["local-cli", "local", "local", "read-only", true, "R", "R", "R", "R"],
  ["local-cli", "local", "local", "drafts", true, "R", "R", "R", "R"],
  ["local-cli", "local", "local", "full", true, "R", "R", "R", "R"],
  ["local-cli", "local", "staging", "off", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "staging", "read-only", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "staging", "drafts", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "staging", "full", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "staging", "off", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "staging", "read-only", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "staging", "drafts", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "staging", "full", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "production", "off", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "production", "read-only", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "production", "drafts", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "production", "full", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "production", "off", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "production", "read-only", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "production", "drafts", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "production", "full", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "unknown", "off", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "unknown", "read-only", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "unknown", "drafts", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "unknown", "full", false, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "unknown", "off", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "unknown", "read-only", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "unknown", "drafts", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  ["local-cli", "local", "unknown", "full", true, "LOCAL", "LOCAL", "LOCAL", "LOCAL"],
  // person-session through the site door
  ["person-session", "site", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "local", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "site", "local", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "site", "local", "full", false, "R", "R", "R", "R"],
  ["person-session", "site", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "staging", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "site", "staging", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "site", "staging", "full", false, "R", "R", "R", "R"],
  ["person-session", "site", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "production", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "site", "production", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "site", "production", "full", false, "R", "R", "R", "R"],
  ["person-session", "site", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "unknown", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "site", "unknown", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "site", "unknown", "full", false, "R", "R", "R", "R"],
  ["person-session", "site", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "site", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // person-session through the chat door
  ["person-session", "chat", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "local", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "chat", "local", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "chat", "local", "full", false, "R", "R", "R", "R"],
  ["person-session", "chat", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "staging", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "chat", "staging", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "chat", "staging", "full", false, "R", "R", "R", "R"],
  ["person-session", "chat", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "production", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "chat", "production", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "chat", "production", "full", false, "R", "R", "R", "R"],
  ["person-session", "chat", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "unknown", "read-only", false, "R", "R", "R", "R"],
  ["person-session", "chat", "unknown", "drafts", false, "R", "R", "R", "R"],
  ["person-session", "chat", "unknown", "full", false, "R", "R", "R", "R"],
  ["person-session", "chat", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["person-session", "chat", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // cli-sign-in through the site door
  ["cli-sign-in", "site", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "local", "read-only", false, "R", "R", "R", "R"],
  ["cli-sign-in", "site", "local", "drafts", false, "R", "R", "R", "R"],
  ["cli-sign-in", "site", "local", "full", false, "R", "R", "R", "R"],
  ["cli-sign-in", "site", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "staging", "read-only", false, "R", "R", "R", "R"],
  ["cli-sign-in", "site", "staging", "drafts", false, "R", "R", "R", "R"],
  ["cli-sign-in", "site", "staging", "full", false, "R", "R", "R", "R"],
  ["cli-sign-in", "site", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "production", "read-only", false, "R", "R", "R", "P"],
  ["cli-sign-in", "site", "production", "drafts", false, "R", "R", "R", "P"],
  ["cli-sign-in", "site", "production", "full", false, "R", "R", "R", "P"],
  ["cli-sign-in", "site", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "unknown", "read-only", false, "R", "R", "R", "P"],
  ["cli-sign-in", "site", "unknown", "drafts", false, "R", "R", "R", "P"],
  ["cli-sign-in", "site", "unknown", "full", false, "R", "R", "R", "P"],
  ["cli-sign-in", "site", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "site", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // cli-sign-in through the chat door
  ["cli-sign-in", "chat", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "local", "read-only", false, "R", "R", "R", "R"],
  ["cli-sign-in", "chat", "local", "drafts", false, "R", "R", "R", "R"],
  ["cli-sign-in", "chat", "local", "full", false, "R", "R", "R", "R"],
  ["cli-sign-in", "chat", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "staging", "read-only", false, "R", "R", "R", "R"],
  ["cli-sign-in", "chat", "staging", "drafts", false, "R", "R", "R", "R"],
  ["cli-sign-in", "chat", "staging", "full", false, "R", "R", "R", "R"],
  ["cli-sign-in", "chat", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "production", "read-only", false, "R", "R", "R", "P"],
  ["cli-sign-in", "chat", "production", "drafts", false, "R", "R", "R", "P"],
  ["cli-sign-in", "chat", "production", "full", false, "R", "R", "R", "P"],
  ["cli-sign-in", "chat", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "unknown", "read-only", false, "R", "R", "R", "P"],
  ["cli-sign-in", "chat", "unknown", "drafts", false, "R", "R", "R", "P"],
  ["cli-sign-in", "chat", "unknown", "full", false, "R", "R", "R", "P"],
  ["cli-sign-in", "chat", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["cli-sign-in", "chat", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // agent-pass through the site door
  ["agent-pass", "site", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "site", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "site", "local", "full", false, "R", "R", "R", "R"],
  ["agent-pass", "site", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "site", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "site", "staging", "full", false, "R", "R", "R", "R"],
  ["agent-pass", "site", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "site", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "site", "production", "full", false, "R", "R", "R", "P"],
  ["agent-pass", "site", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "site", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "site", "unknown", "full", false, "R", "R", "R", "P"],
  ["agent-pass", "site", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "site", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // agent-pass through the chat door
  ["agent-pass", "chat", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "chat", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "chat", "local", "full", false, "R", "R", "R", "R"],
  ["agent-pass", "chat", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "chat", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "chat", "staging", "full", false, "R", "R", "R", "R"],
  ["agent-pass", "chat", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "chat", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "chat", "production", "full", false, "R", "R", "R", "P"],
  ["agent-pass", "chat", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-pass", "chat", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-pass", "chat", "unknown", "full", false, "R", "R", "R", "P"],
  ["agent-pass", "chat", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-pass", "chat", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // ai-app through the site door
  ["ai-app", "site", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "site", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "site", "local", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "site", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "site", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "site", "staging", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "site", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "site", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "site", "production", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "site", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "site", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "site", "unknown", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "site", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "site", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // ai-app through the chat door
  ["ai-app", "chat", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "chat", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "chat", "local", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "chat", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "chat", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "chat", "staging", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "chat", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "chat", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "chat", "production", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "chat", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["ai-app", "chat", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "chat", "unknown", "full", false, "R", "R", "CAP", "CAP"],
  ["ai-app", "chat", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["ai-app", "chat", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // agent-key through the site door
  ["agent-key", "site", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "site", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "site", "local", "full", false, "R", "R", "R", "R"],
  ["agent-key", "site", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "site", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "site", "staging", "full", false, "R", "R", "R", "R"],
  ["agent-key", "site", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "site", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "site", "production", "full", false, "R", "R", "R", "P"],
  ["agent-key", "site", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "site", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "site", "unknown", "full", false, "R", "R", "R", "P"],
  ["agent-key", "site", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "site", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // agent-key through the chat door
  ["agent-key", "chat", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "local", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "chat", "local", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "chat", "local", "full", false, "R", "R", "R", "R"],
  ["agent-key", "chat", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "staging", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "chat", "staging", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "chat", "staging", "full", false, "R", "R", "R", "R"],
  ["agent-key", "chat", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "production", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "chat", "production", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "chat", "production", "full", false, "R", "R", "R", "P"],
  ["agent-key", "chat", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "unknown", "read-only", false, "R", "CAP", "CAP", "CAP"],
  ["agent-key", "chat", "unknown", "drafts", false, "R", "R", "CAP", "CAP"],
  ["agent-key", "chat", "unknown", "full", false, "R", "R", "R", "P"],
  ["agent-key", "chat", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["agent-key", "chat", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // api-key through the site door
  ["api-key", "site", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "local", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "site", "local", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "site", "local", "full", false, "R", "R", "R", "R"],
  ["api-key", "site", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "staging", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "site", "staging", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "site", "staging", "full", false, "R", "R", "R", "R"],
  ["api-key", "site", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "production", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "site", "production", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "site", "production", "full", false, "R", "R", "R", "R"],
  ["api-key", "site", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "unknown", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "site", "unknown", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "site", "unknown", "full", false, "R", "R", "R", "R"],
  ["api-key", "site", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "site", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
  // api-key through the chat door
  ["api-key", "chat", "local", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "local", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "chat", "local", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "chat", "local", "full", false, "R", "R", "R", "R"],
  ["api-key", "chat", "local", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "local", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "local", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "local", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "staging", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "staging", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "chat", "staging", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "chat", "staging", "full", false, "R", "R", "R", "R"],
  ["api-key", "chat", "staging", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "staging", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "staging", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "staging", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "production", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "production", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "chat", "production", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "chat", "production", "full", false, "R", "R", "R", "R"],
  ["api-key", "chat", "production", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "production", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "production", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "production", "full", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "unknown", "off", false, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "unknown", "read-only", false, "R", "R", "R", "R"],
  ["api-key", "chat", "unknown", "drafts", false, "R", "R", "R", "R"],
  ["api-key", "chat", "unknown", "full", false, "R", "R", "R", "R"],
  ["api-key", "chat", "unknown", "off", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "unknown", "read-only", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "unknown", "drafts", true, "OFF", "OFF", "OFF", "OFF"],
  ["api-key", "chat", "unknown", "full", true, "OFF", "OFF", "OFF", "OFF"],
];

const PLAIN_EFFECTS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

function question(
  caller: PolicyCaller,
  door: Door,
  environment: PolicyEnvironment,
  aiAccess: AIAccessLevel,
  locked: boolean,
  level: RiskLevel,
  plan: PolicyPlan | null = null,
  effects: OperationEffects = PLAIN_EFFECTS
): PolicyInput {
  return {
    operation: { id: "fixture.run", level, effects },
    plan,
    caller,
    door,
    environment,
    aiAccess,
    locked,
  };
}

/** The answer as one of the table's cells, keeping only what the cell names. */
function cellOf(answer: PolicyAnswer): string {
  if (answer.kind === "run") return "R";
  if (answer.kind === "approval-page") return "P";
  switch (answer.code) {
    case "RUN_REFUSED_AI_ACCESS_OFF":
      return "OFF";
    case "AI_ACCESS_LEVEL_EXCEEDED":
      return "CAP";
    case "NOT_A_LOCAL_DATABASE":
      return "LOCAL";
    default:
      return `refuse:${answer.code}`;
  }
}

describe("the policy's matrix", () => {
  it("states every caller on each of its doors exactly once", () => {
    const keys = TABLE.map(([c, d, e, a, l]) => `${c}|${d}|${e}|${a}|${l}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBe(
      ON_DOOR.length * ENVIRONMENTS.length * AI_ACCESS_LEVELS.length * 2
    );
    expect(new Set(TABLE.map(([c, d]) => `${c}|${d}`))).toEqual(
      new Set(ON_DOOR.map(([c, d]) => `${c}|${d}`))
    );
  });

  it.each(TABLE)(
    "%s through the %s door on %s at %s (locked: %s)",
    (caller, door, environment, aiAccess, locked, ...cells) => {
      const answers = RISK_LEVELS.map(level =>
        cellOf(
          decide(question(caller, door, environment, aiAccess, locked, level))
        )
      );
      expect(answers).toEqual(cells);
    }
  );
});

describe("a caller through a door it doesn't come through", () => {
  const offDoor = POLICY_CALLERS.flatMap(caller =>
    DOORS.filter(
      door => !ON_DOOR.some(([c, d]) => c === caller && d === door)
    ).map(door => [caller, door] as const)
  );

  it("covers the CLI elsewhere, everyone else locally, and everyone on deploy", () => {
    expect(offDoor).toEqual([
      ["local-cli", "deploy"],
      ["local-cli", "site"],
      ["local-cli", "chat"],
      ...POLICY_CALLERS.filter(c => c !== "local-cli").flatMap(c => [
        [c, "local"],
        [c, "deploy"],
      ]),
    ]);
  });

  it.each(offDoor)(
    "%s through the %s door is refused at every setting, level and target",
    (caller, door) => {
      for (const environment of ENVIRONMENTS)
        for (const aiAccess of AI_ACCESS_LEVELS)
          for (const locked of [false, true])
            for (const level of RISK_LEVELS)
              expect(
                decide(
                  question(caller, door, environment, aiAccess, locked, level)
                )
              ).toMatchObject({ kind: "refuse", code: "CALLER_NOT_ON_DOOR" });
    }
  );
});

describe("the approval page's answer", () => {
  it("names a run the list doesn't place, which can be undone, with no group", () => {
    expect(
      decide(
        question("agent-pass", "site", "production", "full", false, "critical")
      )
    ).toEqual({
      kind: "approval-page",
      group: null,
      cannotBeUndone: false,
      reason:
        "An agent started a critical run on the live site, which waits for a person's approval on the approval page.",
    });
  });

  it.each([
    ["removes data", { destroys: true, outside: false }],
    ["reaches outside the site", { destroys: false, outside: true }],
  ])("says a run that %s can't be undone", (_what, effects) => {
    const answer = decide(
      question(
        "cli-sign-in",
        "site",
        "production",
        "read-only",
        false,
        "critical",
        // The plan says the run removes nothing for good, so no copy is asked.
        { items: 1, removesForGood: false },
        { ...PLAIN_EFFECTS, ...effects }
      )
    );
    expect(answer).toMatchObject({
      kind: "approval-page",
      group: "cannot-be-undone",
      cannotBeUndone: true,
    });
  });
});

describe("a safety copy first", () => {
  const DESTROYS: OperationEffects = { ...PLAIN_EFFECTS, destroys: true };
  const copyAsked = { kind: "refuse", code: "SAFETY_COPY_NOT_AVAILABLE" };
  /** A change through the site's door on production, by an ordinary key. */
  const change = (plan: PolicyPlan | null, effects = PLAIN_EFFECTS) =>
    decide(
      question(
        "api-key",
        "site",
        "production",
        "full",
        false,
        "change",
        plan,
        effects
      )
    );

  it("is a bulk change only above the bulk number, which is 25", () => {
    expect(BULK_NUMBER).toBe(25);
    for (const environment of ["staging", "production", "unknown"] as const) {
      const at = (items: number) =>
        decide(
          question("api-key", "site", environment, "full", false, "change", {
            items,
          })
        );
      expect(at(25)).toEqual({ kind: "run" });
      expect(at(26)).toMatchObject(copyAsked);
    }
  });

  it("is asked for a run whose plan says it removes data for good, whatever its effects", () => {
    for (const effects of [PLAIN_EFFECTS, DESTROYS]) {
      expect(change({ items: 1, removesForGood: true }, effects)).toMatchObject(
        copyAsked
      );
    }
  });

  it("is not asked for a run that removes data but not for good, such as into the trash", () => {
    expect(change({ items: 1, removesForGood: false }, DESTROYS)).toEqual({
      kind: "run",
    });
  });

  it("is asked for where the plan doesn't say, of a run whose effects remove data", () => {
    expect(change({ items: 1 }, DESTROYS)).toMatchObject(copyAsked);
    expect(change(null, DESTROYS)).toMatchObject(copyAsked);
  });

  it("is not asked for where the plan doesn't say, of a run whose effects remove nothing", () => {
    expect(change({ items: 1 }, PLAIN_EFFECTS)).toEqual({ kind: "run" });
  });

  it("is not asked for where the plan can't count and removes nothing for good", () => {
    expect(change({ items: null, removesForGood: false }, DESTROYS)).toEqual({
      kind: "run",
    });
  });

  it("is not asked for on the person's own machine", () => {
    const big = { items: 1000, removesForGood: true };
    expect(
      decide(
        question("local-cli", "local", "local", "off", false, "change", big)
      )
    ).toEqual({ kind: "run" });
    for (const door of ["site", "chat"] as const) {
      expect(
        decide(question("api-key", door, "local", "full", false, "change", big))
      ).toEqual({ kind: "run" });
    }
  });

  it("is asked for through the AI apps' door as through the command door", () => {
    expect(
      decide(
        question("ai-app", "chat", "staging", "drafts", false, "draft", {
          items: 26,
        })
      )
    ).toMatchObject(copyAsked);
  });

  it("comes before the approval page, so no request is made that can't run", () => {
    expect(
      decide(
        question(
          "agent-pass",
          "site",
          "production",
          "full",
          false,
          "critical",
          {
            items: 26,
          }
        )
      )
    ).toMatchObject(copyAsked);
  });

  it("comes after AI access and the cap, which refuse first", () => {
    const big = { items: 26 };
    expect(
      decide(
        question(
          "agent-pass",
          "site",
          "production",
          "off",
          false,
          "change",
          big
        )
      )
    ).toMatchObject({ kind: "refuse", code: "RUN_REFUSED_AI_ACCESS_OFF" });
    expect(
      decide(
        question("ai-app", "chat", "production", "full", false, "change", big)
      )
    ).toMatchObject({ kind: "refuse", code: "AI_ACCESS_LEVEL_EXCEEDED" });
  });
});

describe("values from outside the types", () => {
  // A caller written in plain JavaScript can hand any value; each fails closed.
  const base = question(
    "agent-pass",
    "site",
    "staging",
    "full",
    false,
    "change"
  );

  it("refuses an unknown caller", () => {
    expect(
      decide({ ...base, caller: "robot" as unknown as PolicyCaller })
    ).toMatchObject({ kind: "refuse", code: "UNKNOWN_CALLER" });
  });

  it("reads an unknown door as the site's command door", () => {
    expect(
      decide({
        ...question("api-key", "site", "staging", "off", false, "read"),
        door: "back-door" as unknown as Door,
      })
    ).toMatchObject({ kind: "refuse", code: "RUN_REFUSED_AI_ACCESS_OFF" });
  });

  it("reads an unknown environment as production", () => {
    expect(
      decide({
        ...base,
        environment: "preview" as unknown as PolicyEnvironment,
        operation: { ...base.operation, level: "critical" },
      })
    ).toMatchObject({ kind: "approval-page" });
  });

  it("reads an unknown AI access level as Off", () => {
    expect(
      decide({ ...base, aiAccess: "everything" as unknown as AIAccessLevel })
    ).toMatchObject({ kind: "refuse", code: "RUN_REFUSED_AI_ACCESS_OFF" });
  });

  it("reads an unknown risk level as critical", () => {
    expect(
      decide({
        ...question("cli-sign-in", "site", "production", "full", false, "read"),
        operation: {
          id: "fixture.run",
          level: "harmless" as unknown as RiskLevel,
          effects: PLAIN_EFFECTS,
        },
      })
    ).toMatchObject({ kind: "approval-page" });
  });
});
