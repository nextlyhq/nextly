/**
 * Files dragged onto, or pasted into, a React Dropzone target under jsdom,
 * shaped as a browser delivers them.
 *
 * jsdom has no `DataTransfer` a test can fill, so the event carries a plain
 * object in its place. It holds `items` as well as `files` and `types`
 * because every browser fills all three, and React Dropzone (through
 * file-selector) reads the files from `items` alone: an object with only
 * `files` describes no browser, and reads as a drag carrying nothing.
 *
 * @module __tests__/helpers/file-drag
 */

/** One entry of a transfer's `items`, as a browser reports a file in it. */
interface FileItem {
  kind: "file";
  type: string;
  getAsFile: () => File;
}

/** What a drag or a paste carrying `files` holds. */
interface FileTransfer {
  files: File[];
  items: FileItem[];
  types: string[];
}

function fileTransfer(files: readonly File[]): FileTransfer {
  return {
    files: [...files],
    items: files.map(file => ({
      kind: "file",
      // A browser reports the file's own type on its item, empty when the
      // platform registers none for it.
      type: file.type,
      getAsFile: () => file,
    })),
    types: files.length > 0 ? ["Files"] : [],
  };
}

/** The init for a drag event (`dragenter`, `dragover`, `drop`) carrying `files`. */
export function filesDrag(files: readonly File[]): {
  dataTransfer: FileTransfer;
} {
  return { dataTransfer: fileTransfer(files) };
}

/** The init for a `paste` carrying `files`, such as a copied image. */
export function filesPaste(files: readonly File[]): {
  clipboardData: FileTransfer;
} {
  return { clipboardData: fileTransfer(files) };
}
