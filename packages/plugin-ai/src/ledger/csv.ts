import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { microToUsd } from "../budgets/money";

import {
  pageIsFull,
  rowsPage,
  totalsPage,
  wholeNumber,
  type LedgerRowRead,
  type MonthlyRowRead,
} from "./totals";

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

/** A ledger row's line: one run. */
function rowLine(row: LedgerRowRead): string {
  const cost = row.costMicroUsd === null ? null : wholeNumber(row.costMicroUsd);
  return csvLine({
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
  });
}

/** A monthly total's line: a month's runs of one person, task and model. */
function totalLine(row: MonthlyRowRead): string {
  const cost = wholeNumber(row.costMicroUsd);
  return csvLine({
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
  });
}

/** One page of a download's lines after the row `after`: their text, the last row's id, and whether more may follow. */
type Part = (
  after: string | null
) => Promise<{ text: string; last: string | null; full: boolean }>;

/** A part of the download from pages `read` answers, each row written by `line`. */
function part<TRow extends { readonly id: string }>(
  read: (after: string | null) => Promise<TRow[]>,
  line: (row: TRow) => string
): Part {
  return async after => {
    const page = await read(after);
    return {
      text: page.map(line).join(""),
      last: page[page.length - 1]?.id ?? null,
      full: pageIsFull(page),
    };
  };
}

/**
 * `header`, then each of `parts` a page at a time, read only as the
 * download is read, and closed after the last part's last page.
 */
function pagedStream(
  header: string,
  parts: readonly Part[]
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = -1;
  let after: string | null = null;
  return new ReadableStream<Uint8Array>({
    pull: async controller => {
      if (index < 0) {
        controller.enqueue(encoder.encode(header));
        index = 0;
        return;
      }
      // A pull that hands nothing on is not asked again, so each reads on
      // until it hands on a page's lines or closes the download.
      for (let read = parts[index]; read !== undefined; read = parts[index]) {
        const page = await read(after);
        after = page.full ? page.last : null;
        if (!page.full) index += 1;
        if (page.text !== "") {
          controller.enqueue(encoder.encode(page.text));
          return;
        }
      }
      controller.close();
    },
  });
}

/**
 * `month`'s usage as a CSV download: a header, then each ledger row, then
 * each monthly total, streamed a page at a time as the download is read, so
 * a month of any size is never held whole. Each page is its own read: no
 * transaction stays open while a slow download is read. A month older than
 * the months kept, which the roll-up may be moving into totals while the
 * download is read, can then list a run in a row and again in a total.
 */
export function usageCsv(
  db: PluginContext["db"],
  month: string
): ReadableStream<Uint8Array> {
  const site = { kind: "site" } as const;
  return pagedStream(`${COLUMNS.join(",")}\r\n`, [
    part(after => rowsPage(db, month, site, after), rowLine),
    part(after => totalsPage(db, month, site, after), totalLine),
  ]);
}
