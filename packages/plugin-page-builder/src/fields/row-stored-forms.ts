/**
 * The stored forms of a blocks field in a repeater's row, which core's stored
 * read can't name (`readStored` reads a top-level field or one in named groups
 * only). Read as the system through the Direct API, the entry's stored row
 * found by the id the write gives it, so a row moved within its list is still
 * compared with itself.
 *
 * Read on the pool, so only for a write that runs outside a transaction: one
 * inside a transaction would wait on the connection the transaction holds, so
 * its row reads as unreadable, and the judgement fails closed.
 *
 * @module fields/row-stored-forms
 */
import { isPlainRecord, type BlockDocument } from "@nextlyhq/blocks-engine";
import { getCachedNextly } from "@nextlyhq/plugin-sdk";

import { formsChangedBy } from "../component-cycle-guard";
import { asDocument } from "../component-store-source";

import type { JudgedField, StoredForms } from "./added-undefined-ids";

/** One step of a field's path: a field's name, and the rows it indexes. */
interface PathStep {
  readonly name: string;
  readonly rows: readonly number[];
}

/** `sections[0].body` → the steps it names; undefined for a path it can't read. */
function stepsOf(path: string): PathStep[] | undefined {
  const steps: PathStep[] = [];
  for (const part of path.split(".")) {
    const match = /^([^[\]]+)((?:\[\d+\])*)$/.exec(part);
    if (match === null) return undefined;
    const rows = [...match[2].matchAll(/\[(\d+)\]/g)].map(found =>
      Number(found[1])
    );
    steps.push({ name: match[1], rows });
  }
  return steps;
}

/**
 * The value at `steps` in `stored`, each row found by the id the written row
 * at the same place carries; undefined where a row has no id or no stored row
 * holds it (a new row).
 */
function valueAt(
  written: unknown,
  stored: unknown,
  steps: readonly PathStep[]
): unknown {
  let inWrite = written;
  let inStore = stored;
  for (const step of steps) {
    inWrite = isPlainRecord(inWrite) ? inWrite[step.name] : undefined;
    inStore = isPlainRecord(inStore) ? inStore[step.name] : undefined;
    for (const index of step.rows) {
      const found = rowAt(inWrite, inStore, index);
      if (found === undefined) return undefined;
      [inWrite, inStore] = found;
    }
  }
  return inStore;
}

/**
 * The written row at `index` and the stored row with its id; undefined where
 * the written row has no id or the stored value is no list.
 */
function rowAt(
  written: unknown,
  stored: unknown,
  index: number
): [unknown, unknown] | undefined {
  const row = Array.isArray(written) ? (written[index] as unknown) : undefined;
  const id = isPlainRecord(row) ? row.id : undefined;
  if (id === undefined || id === null || !Array.isArray(stored)) {
    return undefined;
  }
  return [row, stored.find(each => isPlainRecord(each) && each.id === id)];
}

/**
 * The stored forms the write changes of a blocks field in a repeater's row: a
 * draft save's draft, a publish's draft and live forms. Unreadable where the
 * write runs in a transaction, names no entry, or the read fails; readable
 * and empty for a row no stored entry holds yet.
 */
export async function rowStoredForms(
  args: JudgedField & { readonly data?: Record<string, unknown> }
): Promise<StoredForms> {
  const write = args.write;
  const steps = stepsOf(args.path);
  const unreadable: StoredForms = { forms: [], readable: false };
  if (write === undefined || write.inTransaction || steps === undefined) {
    return unreadable;
  }
  if (!steps.some(step => step.rows.length > 0)) return unreadable;
  if (write.kind === "collection" && write.id === undefined) return unreadable;
  const status = args.data?.status;
  const forms: BlockDocument[] = [];
  try {
    for (const draft of formsChangedBy(
      typeof status === "string" ? status : undefined
    )) {
      const nextly = await getCachedNextly();
      const read = {
        overrideAccess: true as const,
        depth: 0,
        draft,
        ...(write.locale === undefined ? {} : { locale: write.locale }),
      };
      const row =
        write.kind === "single"
          ? await nextly.findSingle({ slug: write.slug, ...read })
          : await nextly.findByID({
              collection: write.slug,
              id: write.id ?? "",
              status: "all",
              ...read,
            } as never);
      const document = asDocument(valueAt(args.data, row, steps));
      if (document !== null) forms.push(document);
    }
  } catch {
    return unreadable;
  }
  return { forms, readable: true };
}
