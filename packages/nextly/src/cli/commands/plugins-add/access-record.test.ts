/**
 * The record of the access approved for each plugin, kept in
 * `nextly.plugins.json` beside the config with the files each plugin added:
 * written per plugin, beside what the file holds already; read back as it was
 * written; and naming who approved it, the person, or "agent X for person Y"
 * where an agent ran the command, the person being the local owner where the
 * database has one and the git user where it does not.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  accessRecordOf,
  approvedByText,
  readAccessRecords,
  whoApproves,
  writeAccessRecord,
  type AccessApprover,
  type ApproverSources,
} from "./access-record";

let project: string;
let file: string;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "nextly-access-record-"));
  file = join(project, "nextly.plugins.json");
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

const ADA: AccessApprover = {
  person: "Ada Lovelace <ada@example.com>",
  from: "local owner",
  agent: null,
  how: "answered at the terminal",
};

/** Ada as `whoApproves` finds her, before how she approved is known. */
const { how: _how, ...ADA_PERSON } = ADA;

const SEO_LIKE = {
  access: {
    content: { reads: [{ every: ["collection" as const, "single" as const] }] },
    publicAddresses: ["/sitemap.xml", "/robots.txt"],
  },
  admin: { pages: [{ path: "overview" }] },
};

describe("accessRecordOf", () => {
  it("holds the version, the words approved, what was declared and who approved it", () => {
    expect(accessRecordOf("1.2.0", SEO_LIKE, ADA)).toEqual({
      version: "1.2.0",
      approved: [
        "reads every collection and single",
        "adds /sitemap.xml and /robots.txt",
        "adds the admin screen overview",
      ],
      declared: {
        access: SEO_LIKE.access,
        adminPages: ["overview"],
      },
      approvedBy: ADA,
    });
  });

  it("records a package with no declaration as declaring nothing of its access", () => {
    expect(accessRecordOf("1.0.0", undefined, ADA)).toEqual({
      version: "1.0.0",
      approved: ["does not declare what it may access"],
      declared: null,
      approvedBy: ADA,
    });
  });
});

describe("writeAccessRecord and readAccessRecords", () => {
  it("writes a new record file with the plugin's access, and no files", async () => {
    await writeAccessRecord(
      file,
      "@acme/seo",
      accessRecordOf("1.2.0", SEO_LIKE, ADA)
    );
    const written = JSON.parse(await readFile(file, "utf8")) as unknown;
    expect(written).toEqual({
      format: 1,
      plugins: {
        "@acme/seo": {
          files: [],
          access: accessRecordOf("1.2.0", SEO_LIKE, ADA),
        },
      },
    });
    expect(await readAccessRecords(file)).toEqual({
      "@acme/seo": accessRecordOf("1.2.0", SEO_LIKE, ADA),
    });
  });

  it("keeps the files a plugin added, other plugins and keys it does not know", async () => {
    const before = {
      format: 1,
      later: true,
      plugins: {
        "@acme/seo": {
          files: [{ path: "app/robots.ts", sha256: "abc" }],
          note: "kept",
        },
        "@acme/other": { files: [] },
      },
    };
    await writeFile(file, `${JSON.stringify(before, null, 2)}\n`);
    await writeAccessRecord(
      file,
      "@acme/seo",
      accessRecordOf("1.2.0", SEO_LIKE, ADA)
    );
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      ...before,
      plugins: {
        ...before.plugins,
        "@acme/seo": {
          ...before.plugins["@acme/seo"],
          access: accessRecordOf("1.2.0", SEO_LIKE, ADA),
        },
      },
    });
  });

  it("keeps keys it does not know inside another plugin's access record", async () => {
    // A record a later release wrote, with details this one does not read.
    const later = {
      ...accessRecordOf("1.0.0", SEO_LIKE, ADA),
      reviewed: "2027-01-01",
      declared: { access: SEO_LIKE.access, adminPages: [], scopes: ["x"] },
      approvedBy: { ...ADA, team: "web" },
    };
    const before = {
      format: 1,
      plugins: { "@acme/seo": { files: [], access: later } },
    };
    await writeFile(file, `${JSON.stringify(before, null, 2)}\n`);
    await writeAccessRecord(
      file,
      "@acme/other",
      accessRecordOf("2.0.0", undefined, ADA)
    );
    const written = JSON.parse(await readFile(file, "utf8")) as {
      plugins: Record<string, unknown>;
    };
    expect(written.plugins["@acme/seo"]).toEqual(before.plugins["@acme/seo"]);
  });

  it("refuses to write beside an access record it can't read, and leaves the file as it is", async () => {
    const text = JSON.stringify({
      format: 1,
      plugins: { "@acme/seo": { files: [], access: { version: 3 } } },
    });
    await writeFile(file, text);
    await expect(
      writeAccessRecord(file, "@acme/other", accessRecordOf("1.0.0", {}, ADA))
    ).rejects.toThrow(/nextly\.plugins\.json can't be read/);
    expect(await readFile(file, "utf8")).toBe(text);
  });

  it("replaces the access an earlier add recorded for the same plugin", async () => {
    await writeAccessRecord(
      file,
      "@acme/seo",
      accessRecordOf("1.0.0", undefined, ADA)
    );
    await writeAccessRecord(
      file,
      "@acme/seo",
      accessRecordOf("1.2.0", SEO_LIKE, ADA)
    );
    expect((await readAccessRecords(file))["@acme/seo"]?.version).toBe("1.2.0");
  });

  it("reads no records from a project without the file, or a plugin recorded with files only", async () => {
    expect(await readAccessRecords(file)).toEqual({});
    await writeFile(
      file,
      JSON.stringify({ format: 1, plugins: { "@acme/seo": { files: [] } } })
    );
    expect(await readAccessRecords(file)).toEqual({});
  });

  it("refuses a file it can't read as a record, and leaves it as it is", async () => {
    await writeFile(file, "{ not json");
    await expect(
      writeAccessRecord(file, "@acme/seo", accessRecordOf("1.0.0", {}, ADA))
    ).rejects.toThrow(/nextly\.plugins\.json can't be read/);
    expect(await readFile(file, "utf8")).toBe("{ not json");
    await writeFile(file, JSON.stringify({ format: 2, plugins: {} }));
    await expect(readAccessRecords(file)).rejects.toThrow(
      /nextly\.plugins\.json can't be read/
    );
  });
});

describe("whoApproves", () => {
  /** Sources answering as given, so each case reads only what it names. */
  const sources = (over: Partial<ApproverSources>): ApproverSources => ({
    localOwner: async () => undefined,
    gitUser: async () => undefined,
    agent: async () => null,
    ...over,
  });

  it("names the local owner where the database has one, and no agent for a person's run", async () => {
    const by = await whoApproves(
      { cwd: project },
      sources({
        localOwner: async () => ({
          name: "Ada Lovelace",
          email: "ada@example.com",
        }),
        gitUser: async () => ({
          name: "Someone Else",
          email: "else@example.com",
        }),
      })
    );
    expect(by).toEqual(ADA_PERSON);
    expect(approvedByText(by)).toBe("Ada Lovelace <ada@example.com>");
  });

  it("names the git user where the database has no owner yet", async () => {
    const by = await whoApproves(
      { cwd: project },
      sources({
        gitUser: async () => ({
          name: "Ada Lovelace",
          email: "ada@example.com",
        }),
      })
    );
    expect(by).toEqual({ ...ADA_PERSON, from: "git" });
  });

  it("names the git user's name or email where it has only one", async () => {
    expect(
      (
        await whoApproves(
          { cwd: project },
          sources({ gitUser: async () => ({ email: "ada@example.com" }) })
        )
      ).person
    ).toBe("ada@example.com");
    expect(
      (
        await whoApproves(
          { cwd: project },
          sources({ gitUser: async () => ({ name: "Ada" }) })
        )
      ).person
    ).toBe("Ada");
  });

  it("says the person is unknown where neither can be read", async () => {
    expect(await whoApproves({ cwd: project }, sources({}))).toEqual({
      person: "unknown",
      from: "unknown",
      agent: null,
    });
  });

  it("names the agent that ran the command for the person, as agent X for person Y", async () => {
    const by = await whoApproves(
      { cwd: project },
      sources({
        localOwner: async () => ({
          name: "Ada Lovelace",
          email: "ada@example.com",
        }),
        agent: async () => "claude-code",
      })
    );
    expect(by).toEqual({ ...ADA_PERSON, agent: "claude-code" });
    expect(approvedByText(by)).toBe(
      "agent claude-code for Ada Lovelace <ada@example.com>"
    );
  });

  it("falls back to the git user where reading the owner fails", async () => {
    const by = await whoApproves(
      { cwd: project },
      sources({
        localOwner: async () => {
          throw new Error("the database can't be opened");
        },
        gitUser: async () => ({
          name: "Ada Lovelace",
          email: "ada@example.com",
        }),
      })
    );
    expect(by.from).toBe("git");
  });
});
