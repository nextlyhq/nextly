/**
 * The Schema Builder's definition file has one writer, its save. A development server answers no
 * request that writes the file on its own: `/_dev/schema/...` is the router's unknown path, for an
 * entity handed to it and for a delete, and the file is left as the save wrote it.
 *
 * A second writer held its own idea of which settings an entity has, and replaced the save's entry
 * with one that lacked the others, which the migration written a moment before still recorded.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { sanitizeConfig } from "../../shared/types/config";
import { _recordRegisteredLocalizationForTest } from "../auth-handler";

const CONFIG = sanitizeConfig({
  collections: [],
  db: { uiSchemaFile: "./ui-schema.json" },
});
const WRITTEN_BY_THE_SAVE = `${JSON.stringify({
  collections: [
    {
      slug: "posts",
      admin: { icon: "FileText" },
      fields: [{ name: "note", type: "text" }],
    },
  ],
})}\n`;

const from = process.cwd();
let project: string;
let instance: TestNextly | undefined;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "nextly-one-writer-"));
  await writeFile(join(project, "ui-schema.json"), WRITTEN_BY_THE_SAVE);
  instance = await createTestNextly({ basePath: project });
  // The services were registered from this config, as a development server's own boot records.
  _recordRegisteredLocalizationForTest(CONFIG);
  vi.stubEnv("NODE_ENV", "development");
  // Where a request's writer looks for the file: the folder the server runs in.
  process.chdir(project);
});

afterEach(async () => {
  process.chdir(from);
  vi.unstubAllEnvs();
  await instance?.destroy();
  instance = undefined;
  await rm(project, { recursive: true, force: true });
});

it.each([
  [
    "POST",
    ["_dev", "schema", "collection"],
    { slug: "posts", fields: [{ name: "note", type: "text" }] },
  ],
  ["DELETE", ["_dev", "schema", "collection", "posts"], undefined],
] as const)(
  "answers %s to the definition file as a path it does not serve, and leaves the file",
  async (method, params, body) => {
    const handlers = createDynamicHandlers({ config: CONFIG });
    const send = (path: readonly string[]) =>
      handlers[method](
        new Request(`http://localhost/admin/api/${path.join("/")}`, {
          method,
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params: [...path] }) }
      );

    const answered = await send(params);
    const unknown = await send(["_dev", "nothing-here"]);

    expect(answered.status).toBe(unknown.status);
    expect(answered.ok).toBe(false);
    const file = join(project, "ui-schema.json");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf-8")).toBe(WRITTEN_BY_THE_SAVE);
  }
);
