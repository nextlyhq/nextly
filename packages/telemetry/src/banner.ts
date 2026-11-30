import pc from "picocolors";

export interface MaybeShowBannerOptions {
  disabled: boolean;
  notifiedAt: number | null;
  markNotified: () => void;
  out?: (chunk: string) => void;
}

// Prints the one-time telemetry notice. Kept as plain writes (not @clack/prompts)
// so @nextlyhq/telemetry has no prompt-library dependency and can be called from
// any CLI entry point without forcing a specific UI framework.
export function maybeShowBanner(opts: MaybeShowBannerOptions): void {
  const write = opts.out ?? (chunk => process.stderr.write(chunk));
  if (opts.disabled) return;
  if (opts.notifiedAt !== null) return;

  // The never-sent list and its one exception are the docs page's own
  // sentences (docs/telemetry.mdx), wrapped for a terminal; banner.test.ts
  // checks that this notice contains both sentences as the page has them.
  const lines = [
    "",
    pc.bold("Anonymous telemetry"),
    "",
    "Nextly sends anonymous usage data to improve the tool.",
    "",
    "Never sent: your name or email, file paths or folder names, project or site",
    "names, URLs or host names, the names you give collections, fields or plugins,",
    "content of any kind, environment values, connection strings, keys, or error",
    "messages and stack traces.",
    "",
    "Releases up to now have one exception: when a nextly command fails, they send",
    "the first word typed after nextly, and that word can be an option with its",
    "value, such as a folder path given as --cwd=….",
    "",
    `Learn what we collect: ${pc.cyan("https://nextlyhq.com/docs/telemetry")}`,
    `Opt out now: ${pc.bold("nextly telemetry disable")}`,
    `               (or set ${pc.bold("NEXTLY_TELEMETRY_DISABLED=1")})`,
    "",
    pc.dim("This notice shows once."),
    "",
  ];

  for (const line of lines) {
    write(`${line}\n`);
  }

  opts.markNotified();
}
