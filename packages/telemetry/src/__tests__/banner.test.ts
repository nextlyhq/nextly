import { readFileSync } from "node:fs";

import { describe, it, expect, vi } from "vitest";

import { maybeShowBanner } from "../banner.js";

// The docs' telemetry page is the public statement of what is sent; the
// banner must say the same, so its sentences are read from the page rather
// than copied into this test.
const DOCS_PAGE = new URL("../../../../docs/telemetry.mdx", import.meta.url);

/** A docs sentence as the terminal shows it: no Markdown code marks. */
function docsSentence(startsWith: string): string {
  const line = readFileSync(DOCS_PAGE, "utf-8")
    .split("\n")
    .find(l => l.startsWith(startsWith));
  if (!line)
    throw new Error(`docs/telemetry.mdx has no line starting "${startsWith}"`);
  return line.replace(/`/g, "").trim();
}

/** The banner as one line of plain text: colours removed, wrapping undone. */
function plainBanner(): string {
  const writes: string[] = [];
  maybeShowBanner({
    disabled: false,
    notifiedAt: null,
    markNotified: () => {},
    out: s => {
      writes.push(s);
    },
  });
  return writes
    .join("")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function makeStream() {
  const writes: string[] = [];
  return {
    write: (s: string) => {
      writes.push(s);
      return true;
    },
    writes,
  };
}

describe("maybeShowBanner", () => {
  it("does NOT print when disabled", () => {
    const out = makeStream();
    const markNotified = vi.fn();
    maybeShowBanner({
      disabled: true,
      notifiedAt: null,
      markNotified,
      out: out.write,
    });
    expect(out.writes).toHaveLength(0);
    expect(markNotified).not.toHaveBeenCalled();
  });
  it("does NOT print when notifiedAt is set", () => {
    const out = makeStream();
    const markNotified = vi.fn();
    maybeShowBanner({
      disabled: false,
      notifiedAt: 123,
      markNotified,
      out: out.write,
    });
    expect(out.writes).toHaveLength(0);
    expect(markNotified).not.toHaveBeenCalled();
  });
  it("prints and marks notified when enabled + notifiedAt null", () => {
    const out = makeStream();
    const markNotified = vi.fn();
    maybeShowBanner({
      disabled: false,
      notifiedAt: null,
      markNotified,
      out: out.write,
    });
    expect(out.writes.length).toBeGreaterThan(0);
    const combined = out.writes.join("");
    expect(combined).toContain("Anonymous telemetry");
    expect(combined).toContain("https://nextlyhq.com/docs/telemetry");
    expect(combined).toContain("nextly telemetry disable");
    expect(combined).toContain("NEXTLY_TELEMETRY_DISABLED=1");
    expect(markNotified).toHaveBeenCalledTimes(1);
  });

  it("says what is never sent, and its one exception, as the docs page does", () => {
    const banner = plainBanner();
    expect(banner).toContain(docsSentence("Never sent:"));
    expect(banner).toContain(
      docsSentence("Releases up to now have one exception:")
    );
  });

  it("no longer promises that no path is ever collected", () => {
    // A failed `nextly` command can send a `--cwd=` or `--config=` path.
    expect(plainBanner()).not.toMatch(/No project names, paths/);
    expect(plainBanner()).not.toMatch(/ever collected/);
  });
});
