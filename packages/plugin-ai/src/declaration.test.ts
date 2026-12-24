/**
 * The package's declaration, the `nextly` key of its package.json, against
 * the plugin's own definition and the entry `nextly plugins add` places it
 * from, so the two cannot be published disagreeing.
 */
import { readFileSync } from "node:fs";

import { checkPluginPackageDeclaration } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import * as entry from "./index";
import { ai, AI_PLUGIN_NAME } from "./index";
import { providerVariables, usualHosts } from "./providers/catalog";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { nextly?: Record<string, unknown> };

// Every kind with one usual address, so the definition declares exactly the
// hosts the declaration lists: a site's own addresses (Azure's resource,
// Bedrock's region, a `baseURL`) come from its configuration alone.
const plugin = () =>
  ai({
    providers: [
      { kind: "openai" },
      { kind: "anthropic" },
      { kind: "google" },
      { kind: "mistral" },
      { kind: "gateway" },
    ],
  });

describe("the package's declaration", () => {
  it("agrees with the plugin's definition and the entry it is placed from", () => {
    expect(
      checkPluginPackageDeclaration(manifest, plugin(), {
        databases: ["postgresql", "mysql", "sqlite"],
        exports: entry,
      })
    ).toEqual([]);
  });

  it("is held to the definition: a table it leaves out is named", () => {
    // The control: the same check over a declaration missing one of the
    // package's tables reports it, so the pass above is the check's verdict.
    const tables = (manifest.nextly?.tables ?? []) as string[];
    const short = {
      ...manifest,
      nextly: { ...manifest.nextly, tables: tables.filter(t => t !== "cache") },
    };
    expect(checkPluginPackageDeclaration(short, plugin())).toEqual([
      expect.stringContaining('"cache"'),
    ]);
  });

  it("is held to the definition: an email to the owners it leaves out, or words it changes, is named", () => {
    // The control for the owners' email: the pass above compares the
    // declaration's `access.superAdminEmails` with the definition's, event and
    // words, so what `nextly plugins add` shows is what the code may send.
    const access = (manifest.nextly?.access ?? {}) as {
      superAdminEmails?: { event: string; label: string; why: string }[];
    };
    const emails = access.superAdminEmails ?? [];
    expect(emails.map(email => email.event)).toEqual(["providers-changed"]);
    const withEmails = (superAdminEmails: unknown[]) => ({
      ...manifest,
      nextly: {
        ...manifest.nextly,
        access: { ...access, superAdminEmails },
      },
    });
    expect(checkPluginPackageDeclaration(withEmails([]), plugin())).toEqual([
      expect.stringContaining('"providers-changed"'),
    ]);
    expect(
      checkPluginPackageDeclaration(
        withEmails(emails.map(email => ({ ...email, why: "Other words." }))),
        plugin()
      )
    ).toEqual([expect.stringContaining('"providers-changed"')]);
  });

  it("lists every variable a provider reads, none required, each secret but the region", () => {
    const env = (manifest.nextly?.env ?? []) as {
      name: string;
      description: string;
      required: boolean;
      secret: boolean;
    }[];
    const byName = (a: { name: string }, b: { name: string }) =>
      a.name.localeCompare(b.name);
    expect(
      env.map(({ name, secret }) => ({ name, secret })).sort(byName)
    ).toEqual([...providerVariables()].sort(byName));
    expect(env.every(variable => !variable.required)).toBe(true);
    // Each description reads as English: "an OpenAI provider", not "a OpenAI".
    expect(
      env.filter(variable => /\ba [AEIOU]/.test(variable.description))
    ).toEqual([]);
  });
});

describe("the package's display name", () => {
  it("is AI, the name the catalogue and the admin show it by", () => {
    // The declaration check above reads it too, so a key the declaration's
    // format didn't accept would fail there.
    expect(manifest.nextly?.displayName).toBe("AI");
  });
});

describe("the package's declared outbound hosts", () => {
  it("are each usual provider host, read from the table providers are called from", () => {
    const access = (manifest.nextly?.access ?? {}) as { outbound?: string[] };
    expect([...(access.outbound ?? [])].sort()).toEqual(usualHosts().sort());
  });

  it("are held to the definition: a site's own provider host is one the declaration leaves out", () => {
    // The control: a definition with an owner-given address differs from the
    // declaration, so the agreement above is the check's verdict, not a
    // comparison that ignores outbound hosts.
    const own = ai({
      providers: [
        {
          kind: "openai-compatible",
          id: "own",
          baseURL: "https://models.example.com/v1",
        },
      ],
    });
    expect(checkPluginPackageDeclaration(manifest, own)).toEqual(
      expect.arrayContaining([expect.stringContaining('"models.example.com"')])
    );
  });
});

describe("the package's install option", () => {
  const options = () =>
    ((manifest.nextly?.plugin ?? {}) as { options?: Record<string, unknown> })
      .options ?? {};

  it("is one optional provider, so a plain add still writes ai() with nothing to answer", () => {
    expect(Object.keys(options())).toEqual(["provider"]);
    expect(options().provider).toMatchObject({ required: false });
  });

  it.each(["openai", "anthropic", "google", "mistral", "gateway"] as const)(
    "makes a plugin set up for %s from the call the install makes with it",
    kind => {
      // The install calls the export with each given option under its own
      // name, so `--option provider=<kind>` calls ai({ provider: kind }).
      const made = ai({ provider: kind });
      expect(made.name).toBe(AI_PLUGIN_NAME);
      // The description names every kind it takes, so the prompt and the
      // catalogue never offer one the plugin would refuse.
      expect(
        String((options().provider as { description?: string }).description)
      ).toContain(kind);
    }
  );
});
