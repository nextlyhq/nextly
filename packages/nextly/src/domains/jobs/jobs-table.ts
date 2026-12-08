/**
 * The jobs table's name: a leaf, importing nothing, so a module that only
 * reads a job's state (the start's sweep of kept run counts) need not load
 * the jobs repository and everything it reaches.
 *
 * @module domains/jobs/jobs-table
 */

/** The table jobs are stored in. */
export const JOBS_TABLE = "nextly_jobs";
