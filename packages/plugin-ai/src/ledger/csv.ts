import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { microToUsd } from "../budgets/money";

import { readMonth, wholeNumber } from "./totals";

/**
 * The CSV's columns, one line per ledger row (a run) or per monthly total (a
 * month's runs of one person, task and model, rolled up once older than the
 * months kept). A total leaves a run's own columns empty and says how many
 * runs it holds. Every cost is an estimate, and the columns say so.
 */
const COLUMNS = [
  "month",
  "at",
  "task_owner",
  "task_name",
  "task_version",
  "provider",
  "model",
  "role",
  "person_id",
  "agent_id",
  "started_by",
  "job_id",
  "result",
  "runs",
  "tokens_in",
  "tokens_out",
  "estimated_cost_micro_usd",
  "estimated_cost_usd",
] as const;

type CsvLine = Partial<
  Record<(typeof COLUMNS)[number], string | number | null>
>;

/** The characters a spreadsheet reads a cell starting with as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One cell as CSV writes it: text a spreadsheet would run as a formula
 * (starting `=`, `+`, `-`, `@`, a tab or a carriage return) is given a
 * leading quote, so it opens as text, and a cell holding a comma, a quote or
 * a line break is quoted, its quotes doubled. Numbers are written as they
 * are: a negative number is never one a person typed.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const guarded = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(guarded)
    ? `"${guarded.replace(/"/g, '""')}"`
    : guarded;
}

/** A line of cells, in {@link COLUMNS}' order, ending with CRLF as RFC 4180 has it. */
function csvLine(line: CsvLine): string {
  return `${COLUMNS.map(column => csvCell(line[column])).join(",")}\r\n`;
}

/**
 * `month`'s usage as CSV: a header, then each ledger row and each monthly
 * total, read whole in one snapshot by the same read as the usage route's
 * totals, so the two agree.
 */
export async function usageCsv(
  db: PluginContext["db"],
  month: string
): Promise<string> {
  const lines = [COLUMNS.join(",") + "\r\n"];
  await readMonth(
    db,
    month,
    { kind: "site" },
    {
      row: row => {
        const cost =
          row.costMicroUsd === null ? null : wholeNumber(row.costMicroUsd);
        lines.push(
          csvLine({
            month: row.month,
            // As a Date, or as the text or number a driver may hand back.
            at: new Date(row.at).toISOString(),
            task_owner: row.taskOwner,
            task_name: row.taskName,
            task_version: row.taskVersion,
            provider: row.provider,
            model: row.model,
            role: row.role,
            person_id: row.personId,
            agent_id: row.agentId,
            started_by: row.startedBy,
            job_id: row.jobId,
            result: row.result,
            runs: 1,
            tokens_in: wholeNumber(row.tokensIn),
            tokens_out: wholeNumber(row.tokensOut),
            // An unpriced run's cost is left empty, not written as zero.
            estimated_cost_micro_usd: cost,
            estimated_cost_usd: cost === null ? null : microToUsd(cost),
          })
        );
      },
      total: row => {
        const cost = wholeNumber(row.costMicroUsd);
        lines.push(
          csvLine({
            month: row.month,
            task_owner: row.taskOwner,
            task_name: row.taskName,
            provider: row.provider,
            model: row.model,
            person_id: row.personId,
            runs: wholeNumber(row.runs),
            tokens_in: wholeNumber(row.tokensIn),
            tokens_out: wholeNumber(row.tokensOut),
            estimated_cost_micro_usd: cost,
            estimated_cost_usd: microToUsd(cost),
          })
        );
      },
    }
  );
  return lines.join("");
}
