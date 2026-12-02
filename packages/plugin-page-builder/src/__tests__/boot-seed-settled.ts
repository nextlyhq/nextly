/**
 * The page builder's own start-up seed waited out after a test boot.
 *
 * The seed (`seedDefaultLayoutAtStart`) begins during the boot, without
 * being awaited, and makes the site's starter header and footer and its
 * default Layout once the boot hands out the instance. A suite that reads or
 * compares everything stored, or counts what a write wrote, from right after
 * its boot would see the seed's writes land in the middle on a database
 * slower than SQLite. Such a suite waits for the seed's run first, whatever
 * it made.
 *
 * @module __tests__/boot-seed-settled
 */
import { lastSeedAtStart } from "../default-layout/install";

/** Wait until the boot's own seed has finished, whether or not it seeded. */
export async function bootSeedSettled(): Promise<void> {
  await lastSeedAtStart();
}
