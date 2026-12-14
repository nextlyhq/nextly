/**
 * The database conditions for Type and Source agree with how a row is read:
 * every row a condition matches is one the reading files there, and every row
 * the reading files there is matched.
 *
 * The rows are every combination of the values the readings decide by (each
 * stored actor value, a plugin person's kind, a value this version does not
 * know, none; an id or none; an agent or none; a deployment or none; each
 * security kind, a plugin's declared kind and one nobody declares; each
 * subject kind and namespace). Each condition is evaluated over each row with
 * SQL's three-valued logic, so a condition that is unknown on a NULL, as
 * `NOT IN` is, counts as no match here as it does in the database.
 *
 * The integration suite runs the same conditions as SQL on every dialect.
 */
import type {
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sourceCondition, typeCondition } from "../activity-log-predicates";
import { ACTIVITY_TYPES } from "../activity-types";
import { ACTIVITY_SOURCES, rowActor } from "../actor-kinds";
import { activityRowKindReading, auditKindReading } from "../kind-readings";
import { publishPluginAuditKinds } from "../plugin-audit-kinds";
import { SECURITY_KINDS } from "../security-kinds";
import { SETTINGS_ACTIVITY_NAMESPACES } from "../settings-activity-namespaces";

type Row = Record<string, string | null>;
type Truth = boolean | null;

/** `pattern` (with `%` only) as a regular expression. */
function likeOf(pattern: string): RegExp {
  const escaped = pattern
    .split("%")
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`, "s");
}

/** One condition over `row`, as SQL evaluates it: true, false or unknown. */
function condition(c: WhereCondition, row: Row): Truth {
  if (!(c.column in row)) {
    throw new Error(`the row has no column ${c.column}`);
  }
  const value = row[c.column];
  switch (c.op) {
    case "IS NULL":
      return value === null;
    case "IS NOT NULL":
      return value !== null;
    default:
      break;
  }
  if (value === null) return null;
  switch (c.op) {
    case "=":
      return value === c.value;
    case "!=":
      return value !== c.value;
    case "IN":
      return (c.value as string[]).includes(value);
    case "NOT IN":
      return !(c.value as string[]).includes(value);
    case "LIKE":
      return likeOf(String(c.value)).test(value);
    default:
      throw new Error(`the evaluator does not take ${c.op}`);
  }
}

function evaluate(clause: WhereClause | WhereCondition, row: Row): Truth {
  if ("column" in clause) return condition(clause, row);
  if (clause.and) {
    const parts = clause.and.map(part => evaluate(part, row));
    if (parts.includes(false)) return false;
    return parts.includes(null) ? null : true;
  }
  if (clause.or) {
    const parts = clause.or.map(part => evaluate(part, row));
    if (parts.includes(true)) return true;
    return parts.includes(null) ? null : false;
  }
  if (clause.not) {
    const inner = evaluate(clause.not, row);
    return inner === null ? null : !inner;
  }
  return true;
}

/** Whether `where` (as a condition builder answers it) matches `row`. */
function matches(where: WhereClause | undefined | null, row: Row): boolean {
  if (where === null) return false;
  if (where === undefined) return true;
  return evaluate(where, row) === true;
}

/** Every combination of `axes`' values. */
function product(axes: Record<string, (string | null)[]>): Row[] {
  return Object.entries(axes).reduce<Row[]>(
    (rows, [column, values]) =>
      rows.flatMap(row => values.map(value => ({ ...row, [column]: value }))),
    [{}]
  );
}

// No empty value: every writer stores NULL for a value it has not got, and
// the conditions take only NULL as none (see the module's note).
const ACTOR_VALUES = [
  null,
  "user",
  "staff",
  "principal",
  "apiKey",
  "automation",
  "release",
  "plugin",
  "deployment",
  "system",
  "core",
  "anonymous",
  "acme:member",
  "robot",
];

/** A plugin's declared kind, published as a running plugin's would be. */
const PLUGIN_KIND = "acme.member-joined";

beforeAll(() => {
  publishPluginAuditKinds(
    new Map([
      [PLUGIN_KIND, { reading: { type: "people", label: "Member joined" } }],
    ])
  );
});

afterAll(() => {
  publishPluginAuditKinds(new Map());
});

describe("a Source in the database agrees with rowActor", () => {
  const activityRows = product({
    actorType: ACTOR_VALUES,
    userId: [null, "u1"],
    agentName: [null, "Claude Code"],
    deploymentHost: [null, "Vercel build"],
  });
  const securityRows = product({
    actorKind: ACTOR_VALUES,
    actorUserId: [null, "u1"],
    actorPrincipalKind: [null, "acme:member"],
    // Every declared kind, so a kind added later is read here the day it is
    // declared, and a plugin's and an undeclared one besides.
    kind: [...Object.keys(SECURITY_KINDS), PLUGIN_KIND, "acme.undeclared"],
    agentName: [null, "Claude Code"],
    deploymentHost: [null, "Vercel build"],
  });

  it.each(ACTIVITY_SOURCES)("%s, on the activity record", source => {
    const where = sourceCondition("activity", [source]);
    for (const row of activityRows) {
      const read = rowActor({
        trail: "activity",
        actorType: row.actorType,
        actorId: row.userId,
        agentName: row.agentName,
        deploymentHost: row.deploymentHost,
      });
      expect(
        matches(where, row),
        `${JSON.stringify(row)} reads as ${read.source}`
      ).toBe(read.source === source);
    }
  });

  it.each(ACTIVITY_SOURCES)("%s, on the security record", source => {
    const where = sourceCondition("security", [source]);
    for (const row of securityRows) {
      const read = rowActor({
        trail: "security",
        kind: row.kind,
        actorType: row.actorKind,
        actorId: row.actorUserId,
        actorPrincipalKind: row.actorPrincipalKind,
        agentName: row.agentName,
        deploymentHost: row.deploymentHost,
      });
      expect(
        matches(where, row),
        `${JSON.stringify(row)} reads as ${read.source}`
      ).toBe(read.source === source);
    }
  });

  it("a list of Sources matches each row of any of them", () => {
    const where = sourceCondition("activity", ["people", "agents"]);
    for (const row of activityRows) {
      const read = rowActor({
        trail: "activity",
        actorType: row.actorType,
        actorId: row.userId,
        agentName: row.agentName,
        deploymentHost: row.deploymentHost,
      });
      expect(matches(where, row)).toBe(
        read.source === "people" || read.source === "agents"
      );
    }
  });
});

describe("a Type in the database agrees with the kinds' readings", () => {
  const activityRows = product({
    subjectKind: [null, "collection", "single", "settings", "media"],
    collection: [...SETTINGS_ACTIVITY_NAMESPACES, "posts", "not-declared"],
    action: ["create", "update", "read"],
    agentName: [null, "Claude Code"],
    agentSessionId: [null, "0b1c2d3e-4f50-4617-8899-aabbccddeeff"],
  });
  const securityRows = [
    ...Object.keys(SECURITY_KINDS),
    PLUGIN_KIND,
    "acme.undeclared",
    "agent-pass-created",
  ].map(kind => ({ kind }));

  it.each(ACTIVITY_TYPES)("%s, on the activity record", type => {
    const where = typeCondition("activity", [type]);
    for (const row of activityRows) {
      const reading = activityRowKindReading({
        subjectKind: row.subjectKind,
        collection: String(row.collection),
        action: row.action,
        agentName: row.agentName,
        agentSessionId: row.agentSessionId,
      });
      expect(
        matches(where, row),
        `${JSON.stringify(row)} reads as ${reading.type}`
      ).toBe(reading.type === type);
    }
  });

  it.each(ACTIVITY_TYPES)("%s, on the security record", type => {
    const where = typeCondition("security", [type]);
    for (const row of securityRows) {
      expect(
        matches(where, row),
        `${row.kind} reads as ${auditKindReading(row.kind).type}`
      ).toBe(auditKindReading(row.kind).type === type);
    }
  });

  it("every Type is matched by some row of the fixture, so none passes by matching nothing", () => {
    for (const type of ACTIVITY_TYPES) {
      const anywhere =
        activityRows.some(row =>
          matches(typeCondition("activity", [type]), row)
        ) ||
        securityRows.some(row =>
          matches(typeCondition("security", [type]), row)
        );
      expect(anywhere, type).toBe(true);
    }
  });
});
