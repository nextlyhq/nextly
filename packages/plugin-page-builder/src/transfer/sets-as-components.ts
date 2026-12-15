/**
 * A transfer file made before header & footer sets were retired, read as the
 * components it carries.
 *
 * A page chooses its header and its footer itself now, so a file holding a
 * set imports the set's header and footer as components (the file already
 * carries them, as everything a set names) and adds no set. A file made from a
 * set is read as one made from its header, or its footer where it has no
 * header, so the import's preview names what arrives. A transfer file holds no
 * page, so no page choice is carried in one; the pages of an archive made
 * before the upgrade are carried over on the site, by the carry-over's rule
 * (`default-layout/carry-over`).
 *
 * @module transfer/sets-as-components
 */
import type { TransferFile } from "./transfer-contract";

/** The parts of a set, in the order the file's new root is chosen from. */
const PARTS = ["header", "footer"] as const;

/** `file` with its sets read as their components, by the docblock's rule. */
export function setsAsComponents(file: TransferFile): TransferFile {
  if (file.layouts.length === 0) return file;
  const root =
    file.root.kind === "layout" ? rootOf(file, file.root.id) : file.root;
  return { ...file, root, layouts: [] };
}

/** The component a file made from set `id` is read as made from. */
function rootOf(file: TransferFile, id: string): TransferFile["root"] {
  const set = file.layouts.find(item => item.id === id);
  for (const part of PARTS) {
    const named = set?.areas.find(row => row.area === part)?.component;
    if (
      named !== undefined &&
      file.components.some(component => component.id === named)
    ) {
      return { kind: "component", id: named };
    }
  }
  // A set naming no component the file carries imports nothing; the file
  // still says what it was made from.
  return file.root;
}
