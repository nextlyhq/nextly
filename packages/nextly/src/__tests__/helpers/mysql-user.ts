/**
 * A MySQL account a test makes for itself, ready to log in over plain TCP.
 *
 * MySQL 8's default login method, `caching_sha2_password`, checks a password
 * it has not cached yet only over TLS or with the server's RSA key. mysql2
 * 3.26.6 and later no longer fetch that key over a plain connection unless
 * `allowPublicKeyRetrieval` is set, so a fresh account's first plain login is
 * refused with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` (the CLI reports it as
 * `DATABASE_LOGIN_REFUSED_UNENCRYPTED`, naming TLS and `allowPublicKeyRetrieval`).
 * The suites, and the code they test, connect without
 * TLS.
 *
 * So the account logs in once over TLS here, which puts it in the server's
 * cache; every later login, plain or not, takes the cached path. That is how
 * the test container's root account is made ready too (`scripts/worktree.mjs`).
 * Nothing else changes: the account keeps the server's default login method
 * (`mysql_native_password` is off by default in MySQL 8.4, which CI runs, and
 * gone in 9), and the code under test connects with the options a site has.
 *
 * The cache is the server's. It holds until the account is altered or
 * renamed, privileges are flushed or the server restarts, so make the account
 * after any of those.
 */

/** An account to make: its name, its password, and what it may do. */
export interface MysqlUser {
  name: string;
  password: string;
  /** Each privilege and its target, as GRANT takes them: `PROCESS ON *.*`. */
  grants: readonly string[];
}

/**
 * Make `user` on the server `url` names, grant it what it may do and log it
 * in once, then return `url` as that account. A step that fails removes the
 * account again before the error is rethrown, so none is left behind.
 *
 * `run` runs one statement as an account that may create users.
 */
export async function createMysqlUser(
  run: (statement: string) => Promise<unknown>,
  url: string,
  user: MysqlUser
): Promise<string> {
  const account = `'${user.name}'@'%'`;
  const own = new URL(url);
  own.username = user.name;
  own.password = user.password;
  try {
    await run(`CREATE USER ${account} IDENTIFIED BY '${user.password}'`);
    for (const grant of user.grants) {
      await run(`GRANT ${grant} TO ${account}`);
    }
    await cacheMysqlLogin(own.toString());
  } catch (error) {
    await run(`DROP USER IF EXISTS ${account}`).catch(() => {});
    throw error;
  }
  return own.toString();
}

/**
 * Log the account `url` names in once over TLS, so the server caches its
 * password and a plain login succeeds from then on. For an account made some
 * other way, such as by the SQL a documentation page gives.
 */
export async function cacheMysqlLogin(url: string): Promise<void> {
  const login = new URL(url);
  // No database: the login is all this needs, and the account may not have
  // been granted one yet.
  login.pathname = "/";
  const { createConnection } = await import("mysql2/promise");
  let connection;
  try {
    connection = await createConnection({
      uri: login.toString(),
      // The test containers' certificates are the self-signed ones MySQL
      // generates when it first starts.
      ssl: { rejectUnauthorized: false },
    });
  } catch (error) {
    throw new Error(
      `Could not log ${login.username} in to the test MySQL server over TLS, which a new account needs once before it can log in without TLS.`,
      { cause: error }
    );
  }
  await connection.end();
}
