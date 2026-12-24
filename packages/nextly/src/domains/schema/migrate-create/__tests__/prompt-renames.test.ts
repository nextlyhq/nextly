import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";

import type { RenameCandidate } from "../../pipeline/pushschema-pipeline-interfaces";

const confirm = vi.fn();
const warn = vi.fn();
/** The value @clack/prompts answers a cancelled prompt with. */
const CANCEL = vi.hoisted(() => Symbol("clack:cancel"));

vi.mock("@clack/prompts", () => ({
  confirm: (...args: unknown[]) => confirm(...args),
  isCancel: (value: unknown) => value === CANCEL,
  cancel: vi.fn(),
  log: { warn: (...args: unknown[]) => warn(...args) },
}));

const { promptRenames } = await import("../prompt-renames");

const candidate = (over: Partial<RenameCandidate> = {}): RenameCandidate => ({
  tableName: "dc_orders",
  fromColumn: "amount",
  toColumn: "total",
  fromType: "numeric(10,2)",
  toType: "float8",
  typesCompatible: true,
  preservesValues: false,
  valueChangeReason:
    "exact decimals become the nearest binary float, so stored digits are lost",
  defaultSuggestion: "rename",
  ...over,
});

const askedWith = () =>
  confirm.mock.calls[0]?.[0] as {
    message: string;
    initialValue: boolean;
  };

beforeEach(() => {
  confirm.mockReset();
  warn.mockReset();
  confirm.mockResolvedValue(true);
});

describe("promptRenames - what the operator is told", () => {
  it("names what happens to the values before asking", async () => {
    await promptRenames([candidate()]);
    expect(askedWith().message).toContain(
      "exact decimals become the nearest binary float"
    );
  });

  it("says declining loses every value, not merely 'data'", async () => {
    await promptRenames([candidate()]);
    expect(askedWith().message).toContain("losing every value instead");
  });

  it("does not warn about values on a rename that preserves them", async () => {
    await promptRenames([
      candidate({
        toType: "numeric(12,2)",
        preservesValues: true,
        valueChangeReason: undefined,
      }),
    ]);
    expect(askedWith().message).not.toContain("CHANGES the stored values");
  });

  it("still suggests the rename when it converts, because declining drops the column", async () => {
    // Deliberate: both answers cost something and this one costs less. A
    // change that makes Enter decline a lossy rename chooses total loss over
    // partial loss, so it is pinned rather than left to preference.
    await promptRenames([candidate()]);
    expect(askedWith().initialValue).toBe(true);
  });

  it("does not suggest a rename the types cannot support", async () => {
    await promptRenames([
      candidate({ typesCompatible: false, defaultSuggestion: "drop_and_add" }),
    ]);
    expect(askedWith().initialValue).toBe(false);
  });
});

describe("promptRenames - non-interactive", () => {
  it("warns when --accept-renames accepts a value-changing rename", async () => {
    const [decision] = await promptRenames([candidate()], {
      nonInteractive: true,
      autoAccept: true,
    });
    expect(decision?.accepted).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("changes the stored values")
    );
  });

  it("stays silent when the accepted rename preserves its values", async () => {
    await promptRenames([candidate({ preservesValues: true })], {
      nonInteractive: true,
      autoAccept: true,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("stays silent when a value-changing rename is declined", async () => {
    const [decision] = await promptRenames([candidate()], {
      nonInteractive: true,
    });
    expect(decision?.accepted).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("promptRenames - a field group", () => {
  const group = candidate({
    tableName: "dc_posts",
    fromColumn: "seo",
    toColumn: "legacySeo",
    fromType: "field group",
    toType: "field group",
    preservesValues: true,
    valueChangeReason: undefined,
    fieldGroupTables: ["comp_seo"],
  });

  it("asks whether its rows move, suggesting the rename", async () => {
    await promptRenames([group]);
    expect(askedWith().message).toContain("field group rename");
    expect(askedWith().message).toContain(
      "Its stored rows in comp_seo move to the new name"
    );
    expect(askedWith().initialValue).toBe(true);
  });

  it("warns when a run that cannot ask declines it, since nothing is dropped to ask consent for", async () => {
    const [decision] = await promptRenames([group], { nonInteractive: true });
    expect(decision?.accepted).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('stay under "seo", where nothing reads them')
    );
  });

  it("stays silent when --accept-renames accepts it", async () => {
    const [decision] = await promptRenames([group], {
      nonInteractive: true,
      autoAccept: true,
    });
    expect(decision?.accepted).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("promptRenames - a cancel", () => {
  /** What `process.exit` was asked for, thrown so the prompt goes no further. */
  class Exited extends Error {
    constructor(readonly code: number | string | null | undefined) {
      super(`process.exit(${String(code)})`);
    }
  }
  let errors: Mock<(message?: unknown) => void>;

  beforeEach(() => {
    errors = vi.fn<(message?: unknown) => void>();
    vi.spyOn(console, "error").mockImplementation(errors);
    vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Exited(code);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exits 130, still saying migrate:create wrote no migration", async () => {
    confirm.mockResolvedValue(CANCEL);
    await expect(promptRenames([candidate()])).rejects.toMatchObject({
      code: 130,
    });
    expect(String(errors.mock.calls[0]?.[0])).toContain(
      "(MIGRATION_CREATE_CANCELLED)"
    );
  });

  it("a no declines the rename and asks nothing more of the run", async () => {
    confirm.mockResolvedValue(false);
    const [decision] = await promptRenames([candidate()]);
    expect(decision?.accepted).toBe(false);
    expect(process.exit).not.toHaveBeenCalled();
  });
});

describe("promptRenames - a field with more than one candidate", () => {
  // Two fields removed and two added on one table: every removed field is offered with every added
  // one, so four questions for at most two renames, and which old field a new one continues cannot
  // be told from their names.
  const pairs = (
    table: string,
    from: readonly string[],
    to: readonly string[]
  ): RenameCandidate[] =>
    from.flatMap(f =>
      to.map(t =>
        candidate({
          tableName: table,
          fromColumn: f,
          toColumn: t,
          fromType: "text",
          toType: "text",
          preservesValues: true,
          valueChangeReason: undefined,
        })
      )
    );
  const asked = () =>
    confirm.mock.calls.map(
      call => (call[0] as { message: string; initialValue: boolean }).message
    );

  it("asks nothing more of a field once it has been paired", async () => {
    // Accepting `author` → `reviewer`, the first asked, pairs both: `author` → `writer` and
    // `editor` → `reviewer` are not asked, and `editor` → `writer` still is.
    confirm.mockResolvedValue(true);
    const decisions = await promptRenames(
      pairs("dc_posts", ["author", "editor"], ["reviewer", "writer"])
    );

    expect(asked()).toHaveLength(2);
    expect(asked()[0]).toContain("dc_posts.author → dc_posts.reviewer");
    expect(asked()[1]).toContain("dc_posts.editor → dc_posts.writer");
    expect(
      decisions
        .filter(d => d.accepted)
        .map(d => `${d.candidate.fromColumn}->${d.candidate.toColumn}`)
    ).toEqual(["author->reviewer", "editor->writer"]);
  });

  it("suggests creating rather than renaming where a field has more than one candidate", async () => {
    confirm.mockResolvedValue(false);
    await promptRenames(
      pairs("dc_posts", ["author", "editor"], ["reviewer", "writer"])
    );

    expect(confirm).toHaveBeenCalled();
    for (const call of confirm.mock.calls) {
      expect((call[0] as { initialValue: boolean }).initialValue).toBe(false);
    }
  });

  it("still suggests the rename where each of its fields has that one candidate", async () => {
    // One field per side on this table, whatever another table holds.
    await promptRenames([
      ...pairs("dc_posts", ["author"], ["writer"]),
      ...pairs("dc_pages", ["title", "label"], ["heading", "caption"]),
    ]);

    const first = confirm.mock.calls[0]?.[0] as
      | { initialValue: boolean }
      | undefined;
    expect(first?.initialValue).toBe(true);
  });
});
