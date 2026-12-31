/**
 * The connection test for a PostgreSQL or MySQL project, run before anything
 * is written: connect, read the version, see what the database holds, and
 * say plainly what is wrong. A terminal flow calls `connectInteractively`
 * from `./prompt`.
 */
export { connectedLine, testConnection } from "./test-connection";
export type { ConnectionResult } from "./types";
