/**
 * Whether this machine lets a test make a file or folder unreadable with its mode bits.
 *
 * A test of a read that fails (a snapshot or a migrations folder it may not open) sets mode
 * `000` and expects the read to be refused. Two places ignore that: Windows, whose file system
 * has no POSIX mode bits for `chmod` to clear, and a process running as root, which reads
 * whatever the mode says. There the read succeeds, and the test would fail on the platform rather
 * than on the code. So the answer is measured once, by trying it, rather than guessed from the
 * platform's name: a temporary file and folder are set to `000`, then read and listed.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Whether `operation` throws: here, whether the mode bits refused the read. */
function refused(operation: () => unknown): boolean {
  try {
    operation();
    return false;
  } catch {
    return true;
  }
}

function measure(): boolean {
  const dir = mkdtempSync(join(tmpdir(), "nextly-mode-bits-"));
  const file = join(dir, "file");
  const folder = join(dir, "folder");
  writeFileSync(file, "x");
  mkdirSync(folder);
  try {
    chmodSync(file, 0o000);
    chmodSync(folder, 0o000);
    return (
      refused(() => readFileSync(file)) && refused(() => readdirSync(folder))
    );
  } finally {
    chmodSync(file, 0o644);
    chmodSync(folder, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** True where mode `000` refuses both a file's read and a folder's listing. */
export const modeBitsDenyReads: boolean = measure();
