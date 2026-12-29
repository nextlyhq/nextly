/**
 * A rebuild of the media usage record in a process of its own, for a suite
 * that stops it part way or runs two at once.
 *
 * Usage: node --import tsx media-rebuild-process.ts <dialect> <url> [hold-start]
 *
 * It prints `beginning` as it begins, and `reading` once it has emptied the
 * record and begun to read, then waits for a line on standard input before it
 * goes on. With `hold-start` it also prints `held` and waits for a line part
 * way through its start, between its name and the mark it takes away. It ends with exit 0
 * once it has marked the record complete, or with exit 1 and why not.
 */
import { once } from "node:events";

import { createAdapter } from "../../../../database/factory";
import { reindexMediaUsage } from "../../../../domains/media/usage/reindex-usage";
import { MetaService } from "../../../../domains/meta/services/meta-service";
import { consoleLogger } from "../../../../shared/types";
import { installRegistryResolver } from "../../../utils/registry-resolver";

const [dialect, url, hold] = process.argv.slice(2);
if (
  (dialect !== "sqlite" && dialect !== "postgresql" && dialect !== "mysql") ||
  url === undefined
) {
  throw new Error("usage: <dialect> <url>");
}

const adapter = await createAdapter({ type: dialect, url });
installRegistryResolver(adapter);

/** Says `word`, then waits for a line on standard input. */
async function waitAt(word: string): Promise<void> {
  process.stdout.write(`${word}\n`);
  await once(process.stdin, "data");
}

const meta = new MetaService(adapter, consoleLogger);
if (hold === "hold-start") {
  const takeAway = meta.delete.bind(meta);
  meta.delete = async (key, executor) => {
    await waitAt("held");
    await takeAway(key, executor);
  };
}
process.stdout.write("beginning\n");
try {
  await reindexMediaUsage({
    adapter,
    heldLanguages: async () => [],
    collections: {
      slugs: async () => ["held"],
      rebuild: async () => {
        await waitAt("reading");
        return 0;
      },
    },
    singles: { slugs: async () => [], rebuild: async () => false },
    meta,
  });
  process.exitCode = 0;
} catch (error) {
  process.stdout.write(`${error instanceof Error ? error.message : ""}\n`);
  process.exitCode = 1;
}
process.stdin.destroy();
await adapter.disconnect();
