// The setup token against a real database: two instances starting at once
// against one empty install each say setup is waiting and how to get a token,
// neither says a token, and none is stored; the command's token is then the
// one setup accepts. Setups racing with that token leave exactly one
// administrator.

import { afterEach, describe, expect, it } from "vitest";

import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import { ServiceContainer } from "../../../services/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { buildAuthRouterDeps } from "../../handlers/deps-bridge";
import { handleSetup } from "../../handlers/setup";
import { issueSetupTokenAtBoot } from "../setup-gate";
import {
  SETUP_TOKEN_LOG_PREFIX,
  SETUP_TOKEN_META_KEY,
  readSetupTokenRecord,
  replaceSetupToken,
  verifySetupToken,
  type SetupTokenMeta,
} from "../setup-token";

const ORIGIN = "http://localhost:3000";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  if (dialect === "sqlite") {
    for (const statement of generateSqliteCoreTableStatements()) {
      await current.adapter.executeQuery(statement);
    }
  }
  return current;
}

function setupRequest(email: string, setupToken: string): Request {
  return new Request(`${ORIGIN}/admin/api/auth/setup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      cookie: "nextly_csrf=tok",
    },
    body: JSON.stringify({
      csrfToken: "tok",
      email,
      name: "Owner",
      password: "Str0ng-P@ssw0rd!",
      setupToken,
    }),
  });
}

describe.each(getConfiguredTestDialects())(
  "the setup token (%s)",
  (dialect: TestDialect) => {
    it("is neither printed nor stored by two instances starting at once against one empty install", async () => {
      const t = await boot(dialect);
      const meta = t.getService("metaService") as unknown as SetupTokenMeta;
      const deps = buildAuthRouterDeps(
        t.getService as unknown as (name: string) => unknown
      );
      const outputs: string[][] = [[], []];
      // The boot's own step, once per instance, each with its own output.
      await Promise.all(
        outputs.map(output =>
          issueSetupTokenAtBoot({
            meta,
            hasAdministrator: deps.hasAdministrator,
            logger: {
              warn: line => output.push(line),
              info: line => output.push(line),
            },
            env: {},
          })
        )
      );
      for (const output of outputs) {
        expect(output).toHaveLength(1);
        expect(output[0].startsWith(SETUP_TOKEN_LOG_PREFIX)).toBe(true);
        expect(output[0]).toContain("`nextly setup token --reveal`");
        // No 43-character base64url run: a generated token's shape.
        expect(output[0]).not.toMatch(/[A-Za-z0-9_-]{43}/);
      }
      expect(await meta.getEntry(SETUP_TOKEN_META_KEY)).toEqual({
        present: false,
      });

      // The control that the row is read at all: the command's token is stored
      // where a start would have stored one, and setup accepts it.
      const made = await replaceSetupToken({ meta, env: {} });
      const token = made.kind === "printed" ? made.token : "";
      expect((await meta.getEntry(SETUP_TOKEN_META_KEY)).present).toBe(true);
      expect(
        await verifySetupToken({
          presented: token,
          readRecord: () => readSetupTokenRecord(meta),
          env: {},
        })
      ).toBe("valid");
    });

    it("creates exactly one administrator when setups with the token race", async () => {
      const t = await boot(dialect);
      const meta = t.getService("metaService") as unknown as SetupTokenMeta;
      const bridged = buildAuthRouterDeps(
        t.getService as unknown as (name: string) => unknown
      );
      // Production's gate, through the real token store and claim.
      const deps = {
        ...bridged,
        setupToken: { ...bridged.setupToken, required: true },
      };
      // The token `nextly setup token` makes: a start makes none.
      const made = await replaceSetupToken({ meta, env: {} });
      const token = made.kind === "printed" ? made.token : "";

      const responses = await Promise.all(
        ["one@example.com", "two@example.com", "three@example.com"].map(email =>
          handleSetup(setupRequest(email, token), deps)
        )
      );
      expect(responses.map(r => r.status).sort()).toEqual([201, 403, 403]);

      const services = new ServiceContainer(t.adapter);
      const { id: superAdmin } = await services.roles.ensureSuperAdminRole();
      const winner = (await responses.find(r => r.status === 201)?.json()) as {
        user: { id: string };
      };
      expect(
        await services.userRoles.listUserRoles(String(winner.user.id))
      ).toContain(superAdmin);
      expect(await deps.hasAdministrator()).toBe(true);
      // Spent with the administrator's creation.
      expect(await readSetupTokenRecord(meta)).toBeNull();
    });
  }
);
