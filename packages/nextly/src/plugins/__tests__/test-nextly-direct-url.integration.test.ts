/**
 * `createTestNextly` in a process whose environment names another database by a direct URL (a
 * developer's `vercel env pull` puts `DATABASE_URL_UNPOOLED` there): the instance's own database
 * is the only one its environment names while it lives, so work that connects over the direct URL
 * cannot reach the developer's database, and the variable is back once the instance is destroyed.
 */
import { afterEach, beforeEach, expect, it } from "vitest";

import { schemaDatabaseUrl } from "../../shared/lib/database-url";
import { createTestNextly, type TestNextly } from "../test-nextly";

const ELSEWHERE = "postgresql://dev:pw@ep-real.example.neon.tech/production";

let before: string | undefined;
let t: TestNextly | undefined;

beforeEach(() => {
  before = process.env.DATABASE_URL_UNPOOLED;
  process.env.DATABASE_URL_UNPOOLED = ELSEWHERE;
});

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  if (before === undefined) delete process.env.DATABASE_URL_UNPOOLED;
  else process.env.DATABASE_URL_UNPOOLED = before;
});

it("hides a direct URL for the instance's life and puts it back", async () => {
  t = await createTestNextly();
  expect(process.env.DATABASE_URL_UNPOOLED).toBeUndefined();
  expect(schemaDatabaseUrl()?.url).not.toBe(ELSEWHERE);
  await t.destroy();
  t = undefined;
  expect(process.env.DATABASE_URL_UNPOOLED).toBe(ELSEWHERE);
});
