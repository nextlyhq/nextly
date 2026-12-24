/**
 * A MySQL 8 login refused over an unencrypted connection is told as a refused login, naming TLS and
 * `allowPublicKeyRetrieval=true` as the docs promise, not as a database the command could not reach.
 * mysql2 gives `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` for a `caching_sha2_password` login the server
 * has not cached, and for a wrong password, over a plain connection; the adapter wraps it.
 */
import { describe, expect, it } from "vitest";

import { CliError } from "../errors/cli-error";
import { connectionFailure } from "../errors/areas/database";

/** mysql2's error for the refused login, as the driver throws it. */
function publicKeyRefusal(): Error {
  return Object.assign(
    new Error(
      "Authentication requires secure connection, or allowPublicKeyRetrieval to be set"
    ),
    { code: "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED" }
  );
}

/** `error` wrapped `depth` times, as the adapter and the factory wrap a driver's error. */
function wrapped(error: Error, depth: number): Error {
  let current = error;
  for (let level = 0; level < depth; level += 1) {
    current = new Error("Failed to connect to the database", {
      cause: current,
    });
  }
  return current;
}

describe("a MySQL login refused over an unencrypted connection", () => {
  it.each([0, 1, 3])(
    "is a refused login naming TLS and allowPublicKeyRetrieval, the driver's error %i deep",
    depth => {
      const error = connectionFailure(
        "mysql",
        wrapped(publicKeyRefusal(), depth)
      );
      expect(error).toBeInstanceOf(CliError);
      const told = error as CliError;
      expect(told.code).toBe("DATABASE_LOGIN_REFUSED_UNENCRYPTED");
      expect(told.next).toContain("allowPublicKeyRetrieval=true");
      expect(told.next).toContain("TLS");
      // The driver can't tell a wrong password from an uncached right one: both are named.
      expect(told.why).toContain("user name or password");
      expect(`${told.what} ${told.why} ${told.next}`).not.toContain(
        "is running"
      );
    }
  );

  it("leaves a connection that never reached the server unreachable", () => {
    const refused = Object.assign(
      new Error("connect ECONNREFUSED 127.0.0.1:3306"),
      {
        code: "ECONNREFUSED",
      }
    );
    expect(connectionFailure("mysql", wrapped(refused, 1)).code).toBe(
      "DATABASE_UNREACHABLE"
    );
  });

  it("reads the code only for MySQL, the one driver that gives it", () => {
    expect(connectionFailure("postgresql", publicKeyRefusal()).code).toBe(
      "DATABASE_UNREACHABLE"
    );
  });
});
