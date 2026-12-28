/**
 * The ledger's tables, as the package's schema defines them: one row per
 * run, the monthly totals older rows are rolled into, and each month's
 * running spend by scope. Named here as the ledger uses them.
 */
export {
  spend as spendTable,
  usage as usageTable,
  usageMonthly as usageMonthlyTable,
} from "../schema/tables";
