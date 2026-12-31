/**
 * A blocks field's value as it is stored, before any read hook of the site's, for whoever has core's
 * check asked of a change of it: core tells the field's own type of the entry that is changed and
 * reads its stored value to it (`PluginFieldWrite.readStored`), and tells nobody else.
 *
 * So the check is run for the look alone: within it the type reads the value and judges nothing. It is
 * told only where the caller may change the entry and read the field, which core asks first.
 *
 * Server-only: it imports `node:async_hooks`, so the field's type loads it at call time, keeping it
 * out of any browser bundle that reaches the package root.
 *
 * @module fields/stored-look
 */
import { AsyncLocalStorage } from "node:async_hooks";

import type { PluginFieldValidateArgs } from "@nextlyhq/plugin-sdk";

type Stored = Awaited<
  ReturnType<NonNullable<PluginFieldValidateArgs["write"]>["readStored"]>
>;

const looks = new AsyncLocalStorage<{ stored?: Stored }>();

/** What the field the check `ask` is about holds; undefined where its type was never told of it. */
export async function storedWhile(
  ask: () => Promise<unknown>
): Promise<Stored | undefined> {
  const look: { stored?: Stored } = {};
  await looks.run(look, ask);
  return look.stored;
}

/** Whether the value is judged for a look alone, which is then given what is stored. */
export async function isLookedAt({
  write,
  path,
}: Pick<PluginFieldValidateArgs, "write" | "path">): Promise<boolean> {
  const look = looks.getStore();
  if (look === undefined || write?.kind !== "collection") return false;
  if (write.id === undefined) return false;
  look.stored = await write.readStored({
    collection: write.slug,
    id: write.id,
    field: path,
    // The draft that waits, or the live entry where none does.
    form: "draft",
  });
  return true;
}
