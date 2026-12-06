/**
 * The `checked-server-calls` codemod over each shape of call a site writes.
 *
 * What separates it from a plausible broken one:
 * - trust put after the call's own options, so it overrides one already set (the
 *   explicit-false and spread cases);
 * - a call naming a `user` left trusted-looking but checked (the Direct API
 *   one must gain trust, the service one must not);
 * - a service's options in a variable made trusted (it may name a user);
 * - a nested call's rewrite lost under its outer call's;
 * - a call that is not a server call touched (another object's `find`, a
 *   namespace the default does not judge).
 */
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

import {
  DIRECT_NAMESPACES,
  rewriteCheckedServerCalls,
  type CodemodResult,
} from "../checked-server-calls";

function run(source: string, file = "app/page.ts"): CodemodResult {
  const result = rewriteCheckedServerCalls(source, file, parse);
  if ("unreadable" in result) throw new Error(result.unreadable);
  return result;
}

/**
 * The lines a plugin's file starts with: an import from Nextly, and `ctx`
 * typed as the plugin's own context, as a hook's parameter is.
 */
const PLUGIN_IMPORT = `import type { PluginContext } from "@nextlyhq/plugin-sdk";\ndeclare const ctx: PluginContext;\n`;

/** How many lines {@link PLUGIN_IMPORT} adds before a fixture's own. */
const PLUGIN_IMPORT_LINES = PLUGIN_IMPORT.split("\n").length - 1;

/**
 * Run `source` as a plugin's file, which imports from Nextly and holds the
 * plugin's own `ctx`, so its `ctx.services` is the plugin's; output and lines
 * are `source`'s own.
 */
function runPlugin(source: string): CodemodResult {
  const result = run(PLUGIN_IMPORT + source);
  expect(result.output.startsWith(PLUGIN_IMPORT)).toBe(true);
  const own = <Site extends { line: number }>(site: Site): Site => ({
    ...site,
    line: site.line - PLUGIN_IMPORT_LINES,
  });
  return {
    output: result.output.slice(PLUGIN_IMPORT.length),
    rewritten: result.rewritten.map(own),
    unrewritable: result.unrewritable.map(own),
  };
}

describe("a Direct API call that relied on the trusted default", () => {
  it("gains overrideAccess: true when it passes options", () => {
    const { output, rewritten } = run(
      `await nextly.find({ collection: "posts", limit: 5 });`
    );
    expect(output).toBe(
      `await nextly.find({ overrideAccess: true, collection: "posts", limit: 5 });`
    );
    expect(rewritten).toEqual([{ line: 1, column: 7, call: "nextly.find" }]);
  });

  it("gains options when it passes none", () => {
    expect(run(`await nextly.users.find();`).output).toBe(
      `await nextly.users.find({ overrideAccess: true });`
    );
  });

  it("keeps a call that names a user trusted, as it was", () => {
    expect(
      run(`nextly.update({ collection: "posts", id, data, user });`).output
    ).toBe(
      `nextly.update({ overrideAccess: true, collection: "posts", id, data, user });`
    );
  });

  it("leaves a call that already says, either way", () => {
    for (const source of [
      `nextly.find({ collection: "posts", overrideAccess: false, user });`,
      `nextly.find({ collection: "posts", overrideAccess: true });`,
      `nextly.find({ collection: "posts", principal });`,
    ]) {
      const result = run(source);
      expect(result.output).toBe(source);
      expect(result.rewritten).toEqual([]);
    }
  });

  it("lists options that spread in a value, which may set overrideAccess to undefined", () => {
    // Trust put before the spread would be overwritten by an undefined one,
    // which followed the old trusted default and is checked now.
    const source = `nextly.find({ ...base, collection: "posts" });`;
    const { output, rewritten, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(rewritten).toEqual([]);
    expect(unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("may set `overrideAccess` to undefined"),
    ]);
  });

  it("lists options held in a name or built by an expression, which may set access or name a person", () => {
    // Trust added to options that name a `principal` would be refused, and
    // trust put before them may be overwritten: neither is safe to write.
    for (const source of [
      `nextly.findSingle(args);`,
      `nextly.find(build(slug));`,
      `nextly.find({ ...asAccount, collection: "orders" });`,
    ]) {
      expect(run(source).output, source).toBe(source);
      expect(
        run(source).unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("may set `overrideAccess`")]);
    }
  });

  it("rewrites a call nested in another's options too", () => {
    const { output, unrewritable } = run(
      `nextly.find(pick(await nextly.count({ collection: "a" })));`
    );
    expect(output).toBe(
      `nextly.find(pick(await nextly.count({ overrideAccess: true, collection: "a" })));`
    );
    expect(unrewritable).toHaveLength(1);
  });

  it("keeps the layout of an object written over several lines", () => {
    const source = [
      "const page = await nextly.find({",
      '  collection: "posts",',
      "  limit: 10,",
      "} as never);",
    ].join("\n");
    expect(run(source).output).toBe(
      [
        "const page = await nextly.find({",
        "  overrideAccess: true,",
        '  collection: "posts",',
        "  limit: 10,",
        "} as never);",
      ].join("\n")
    );
  });

  it("finds the Direct API by every name a site reaches it through", () => {
    const source = [
      // A site's server file, which imports the getters it calls.
      'import { getNextly, getCachedNextly } from "nextly";',
      'import { requireNextly } from "nextly/runtime";',
      'import { getNextlyInstance } from "@/lib/nextly";',
      "const api = await getNextly({ config });",
      "await api.find({ collection: 'a' });",
      "await (await getCachedNextly()).findByID({ collection: 'a', id });",
      "await req.nextly!.create({ collection: 'a', data });",
      "await requireNextly().roles.find({ limit: 1 });",
      "await (await getNextlyInstance()).count({ collection: 'a' });",
    ].join("\n");
    const { rewritten } = run(source);
    expect(rewritten.map(site => site.call)).toEqual([
      "api.find",
      "(await getCachedNextly()).findByID",
      "req.nextly!.create",
      "requireNextly().roles.find",
      "(await getNextlyInstance()).count",
    ]);
  });

  it("rewrites a hook's req.nextly calls, as a site's own hooks make them", () => {
    const source = [
      "export const posts = defineCollection({",
      '  slug: "posts",',
      "  hooks: {",
      "    afterChange: [",
      "      async ({ req, doc }) => {",
      '        await req.nextly.create({ collection: "logs", data: { id: doc.id } });',
      '        const seen = await req?.nextly?.count({ collection: "logs" });',
      "      },",
      "    ],",
      "  },",
      "});",
    ].join("\n");
    const { output, rewritten } = run(source);
    expect(rewritten.map(site => site.call)).toEqual([
      "req.nextly.create",
      "req?.nextly?.count",
    ]);
    expect(output).toContain(
      'req.nextly.create({ overrideAccess: true, collection: "logs", data: { id: doc.id } })'
    );
    expect(output).toContain(
      'req?.nextly?.count({ overrideAccess: true, collection: "logs" })'
    );
  });

  it("makes an instance of one's own trusted where it was, and never reads its calls as the shared one's", () => {
    const source = [
      'import { Nextly } from "nextly";',
      "let trusted: Nextly;",
      "trusted = new Nextly();",
      "const visitor: Nextly = new Nextly({ overrideAccess: false });",
      "const asSam = new Nextly({ user: sam });",
      'await trusted.find({ collection: "a" });',
      'await visitor.find({ collection: "a" });',
      'await asSam.find({ collection: "a" });',
    ].join("\n");
    expect(run(source).output).toBe(
      [
        'import { Nextly } from "nextly";',
        "let trusted: Nextly;",
        "trusted = new Nextly({ overrideAccess: true });",
        "const visitor: Nextly = new Nextly({ overrideAccess: false });",
        "const asSam = new Nextly({ overrideAccess: true, user: sam });",
        'await trusted.find({ collection: "a" });',
        'await visitor.find({ collection: "a" });',
        'await asSam.find({ collection: "a" });',
      ].join("\n")
    );
  });

  it("lists a call on a handle passed in as Nextly, which may be an instance of its own", () => {
    const source = [
      "const list = (api: Nextly) => api.find({ collection: 'a' });",
      "const said = (api: Nextly) => api.find({ collection: 'a', overrideAccess: false });",
      "const roles = (api: Nextly) => api.roles.find({ limit: 1 });",
    ].join("\n");
    const { output, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(unrewritable.map(site => site.call)).toEqual([
      "api.find",
      "api.roles.find",
    ]);
  });

  it("lists a call whose method is chosen at run time, and changes nothing", () => {
    const source = `await nextly[operation]({ collection: "posts" });`;
    const { output, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(unrewritable).toEqual([
      {
        line: 1,
        column: 7,
        call: "nextly[operation]",
        reason: "the method it calls is chosen at run time",
      },
    ]);
  });

  it("lists a call whose arguments are spread in", () => {
    const { output, unrewritable } = run(`nextly.find(...args);`);
    expect(output).toBe(`nextly.find(...args);`);
    expect(unrewritable.map(site => site.reason)).toEqual([
      "its arguments are spread in",
    ]);
  });

  it("lists a call on requireNextly(config)'s instance, whose default it cannot see, and never trusts it", () => {
    const source = [
      'import { requireNextly } from "nextly/runtime";',
      "const api = requireNextly({ overrideAccess: false });",
      "await api.find({ collection: 'orders', user });",
      "await requireNextly(config).users.find({ limit: 1 });",
      "await requireNextly(config).find({ collection: 'a', overrideAccess: true });",
    ].join("\n");
    const { output, rewritten, unrewritable } = run(source);
    // The control a broken codemod fails: a checked read made trusted.
    expect(output).toBe(source);
    expect(rewritten).toEqual([]);
    // The calls on that instance, and each `requireNextly(config)` itself,
    // whose defaults may now throw.
    expect(unrewritable.map(site => [site.call, site.reason])).toEqual([
      [
        "api.find",
        expect.stringContaining("`requireNextly(config)`'s instance"),
      ],
      [
        "requireNextly(config).users.find",
        expect.stringContaining("`requireNextly(config)`'s instance"),
      ],
      ["requireNextly", expect.stringContaining("`requireNextly(defaults)`")],
      ["requireNextly", expect.stringContaining("`requireNextly(defaults)`")],
    ]);
  });

  it("lists a Direct API call on what a function it does not know returns", () => {
    const source = [
      "const read = async (args) => (await instance()).findSingle(args);",
      "await site().users.find({ limit: 1 });",
      // Methods other objects have too are left alone on an unknown call.
      "rows().find(row => row.id === id);",
      "await store().update({ id });",
    ].join("\n");
    const { output, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(unrewritable.map(site => site.call)).toEqual([
      "(await instance()).findSingle",
      "site().users.find",
    ]);
    expect(unrewritable[0]?.reason).toContain("`instance()`");
  });

  it("follows the Direct API through a second name for it", () => {
    const source = [
      'import { nextly as cms, getNextly } from "nextly";',
      "const alias = cms;",
      "let later;",
      "later = await getNextly();",
      "await cms.find({ collection: 'a' });",
      "await alias.find({ collection: 'a' });",
      "await later.find({ collection: 'a' });",
    ].join("\n");
    expect(run(source).output).toBe(
      [
        'import { nextly as cms, getNextly } from "nextly";',
        "const alias = cms;",
        "let later;",
        "later = await getNextly();",
        "await cms.find({ overrideAccess: true, collection: 'a' });",
        "await alias.find({ overrideAccess: true, collection: 'a' });",
        "await later.find({ overrideAccess: true, collection: 'a' });",
      ].join("\n")
    );
  });

  it("reaches media.folders, a namespace inside media", () => {
    expect(run(`await nextly.media.folders.list({ parent });`).output).toBe(
      `await nextly.media.folders.list({ overrideAccess: true, parent });`
    );
  });

  it("lists an instance of one's own built from options in a variable", () => {
    const source = `import { Nextly } from "nextly";\nconst api = new Nextly(config);`;
    const { output, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(unrewritable.map(site => site.call)).toEqual(["new Nextly"]);
  });

  it("lists an instance of one's own whose options spread in a value", () => {
    // The spread may set `overrideAccess` to undefined, which would overwrite
    // trust put before it, and the instance would then be checked.
    for (const source of [
      `import { Nextly } from "nextly";\nconst api = new Nextly({ ...options });`,
      `import { Nextly } from "nextly";\nconst api = new Nextly({ db, ...options });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("spread in a value")]);
    }
    // Options it can read are still made trusted, and stated access is kept.
    expect(
      run(`import { Nextly } from "nextly";\nconst api = new Nextly({ db });`)
        .output
    ).toBe(
      `import { Nextly } from "nextly";\nconst api = new Nextly({ overrideAccess: true, db });`
    );
    const stated = `import { Nextly } from "nextly";\nconst api = new Nextly({ ...options, overrideAccess: false });`;
    expect(run(stated).output).toBe(stated);
  });

  it("keeps a Windows line break where options span lines", () => {
    expect(run(`nextly.find({\r\n  collection: "posts",\r\n});`).output).toBe(
      `nextly.find({\r\n  overrideAccess: true,\r\n  collection: "posts",\r\n});`
    );
  });

  it("leaves what the default does not judge, and other objects' methods", () => {
    for (const source of [
      `nextly.login({ email, password });`,
      `nextly.jobs.queue({ task: "x" });`,
      `nextly.principals.byId(kind, id);`,
      // Asks about a person it names, and takes no access options.
      `nextly.access.check({ userId, resource, operation });`,
      // Runs as a visitor whatever its options say, so trust would change
      // nothing: the forms namespace passes neither trust nor a user on.
      `nextly.forms.find({ status: "published" });`,
      `nextly.forms.submit({ form: "contact", data });`,
      `repository.find({ collection: "posts" });`,
      `db.users.find({ id });`,
    ]) {
      expect(run(source).output).toBe(source);
    }
    expect(DIRECT_NAMESPACES.has("jobs")).toBe(false);
    expect(DIRECT_NAMESPACES.has("access")).toBe(false);
    expect(DIRECT_NAMESPACES.has("forms")).toBe(false);
  });
});

describe("a plugin service call that relied on the trusted default", () => {
  it("gains as: system where it passed no options, filling arguments left off", () => {
    expect(
      runPlugin(`await ctx.services.collections.listEntries(slug);`).output
    ).toBe(
      `await ctx.services.collections.listEntries(slug, undefined, { as: "system" });`
    );
    expect(
      runPlugin(`await ctx.services.collections.createEntry(slug, data);`)
        .output
    ).toBe(
      `await ctx.services.collections.createEntry(slug, data, { as: "system" });`
    );
  });

  it("gains as: system in options naming no caller", () => {
    expect(
      runPlugin(
        `await ctx.services.collections.updateEntry(slug, id, data, { context: { quiet: true } });`
      ).output
    ).toBe(
      `await ctx.services.collections.updateEntry(slug, id, data, { as: "system", context: { quiet: true } });`
    );
    expect(
      runPlugin(
        `const { services } = ctx;\nawait services.media.delete(id, undefined);`
      ).output
    ).toBe(
      `const { services } = ctx;\nawait services.media.delete(id, { as: "system" });`
    );
  });

  it("gives the user service and the media reads as: system where the plugin relied on trust", () => {
    // A request context naming nobody, as these took before, is options now.
    expect(runPlugin(`await ctx.services.users.findById(id, {});`).output).toBe(
      `await ctx.services.users.findById(id, { as: "system" });`
    );
    expect(
      runPlugin(`await ctx.services.users.listUsers({ pagination });`).output
    ).toBe(
      `await ctx.services.users.listUsers({ pagination }, { as: "system" });`
    );
    // A method that took no context gains options after its own arguments.
    expect(
      runPlugin(`await ctx.services.users.changePassword(id, now, next);`)
        .output
    ).toBe(
      `await ctx.services.users.changePassword(id, now, next, { as: "system" });`
    );
    expect(runPlugin(`await ctx.services.media.findById(id, {});`).output).toBe(
      `await ctx.services.media.findById(id, { as: "system" });`
    );
    expect(runPlugin(`await ctx.services.media.isInUse(id);`).output).toBe(
      `await ctx.services.media.isInUse(id, { as: "system" });`
    );
    // The bytes read takes its options after the cap.
    expect(
      runPlugin(`await ctx.services.media.readBytes(id, { maxBytes });`).output
    ).toBe(
      `await ctx.services.media.readBytes(id, { maxBytes }, { as: "system" });`
    );
    expect(
      runPlugin(`await ctx.services.media.listMedia();`).unrewritable
    ).toEqual([
      expect.objectContaining({ reason: "it passes none of its arguments" }),
    ]);
    // A media helper that reads no stored record takes no options.
    const helper = `ctx.services.media.isImage(type);`;
    expect(runPlugin(helper).output).toBe(helper);
  });

  it("lists options whose keys it cannot read, as it lists options it cannot see", () => {
    // `{ ["user"]: editor }` names a person as surely as `{ user: editor }`;
    // a key it cannot read may name one, so neither is given trust.
    for (const options of [`{ ["user"]: editor }`, `{ [key]: value }`]) {
      const source = `ctx.services.collections.listEntries("posts", {}, ${options});`;
      const { output, rewritten, unrewritable } = runPlugin(source);
      expect(output, options).toBe(source);
      expect(rewritten, options).toEqual([]);
      expect(unrewritable, options).toHaveLength(1);
    }
    // A literal key is read as written: this one says who the call is.
    const stated = `ctx.services.collections.listEntries("posts", {}, { [\`as\`]: "user", user });`;
    expect(runPlugin(stated).output).toBe(stated);
    expect(runPlugin(stated).unrewritable).toEqual([]);
    // On the Direct API a key it cannot read may set `overrideAccess` to
    // undefined, as a spread may, and trust put before it would be lost.
    const direct = `await nextly.find({ collection: "a", [key]: value });`;
    expect(run(direct).output).toBe(direct);
    expect(run(direct).unrewritable).toHaveLength(1);
    // A literal key is read as the plain one: `["user"]` as `user`.
    expect(
      run(`await nextly.find({ collection: "a", ["user"]: editor });`).output
    ).toBe(
      run(
        `await nextly.find({ collection: "a", user: editor });`
      ).output.replace("user: editor", '["user"]: editor')
    );
  });

  it("lists a call naming a user with no as: absent at run time, it ran as the system", () => {
    const source = `ctx.services.collections.createEntry(slug, data, { user });`;
    const { output, rewritten, unrewritable } = runPlugin(source);
    expect(output).toBe(source);
    expect(rewritten).toEqual([]);
    expect(unrewritable.map(site => site.reason)).toEqual([
      'it names a `user` and no `as`: if the user can be absent, add `as: "user"` or `as: "system"`',
    ]);
  });

  it("leaves a call that names an as or a person: it was never trusted by default", () => {
    for (const source of [
      `ctx.services.collections.createEntry(slug, data, { as: "user", user });`,
      `ctx.services.collections.deleteEntry(slug, id, { as: "public" });`,
      `ctx.services.collections.findEntryById(slug, id, { principal });`,
    ]) {
      const result = runPlugin(source);
      expect(result.output).toBe(source);
      expect(result.rewritten).toEqual([]);
    }
  });

  it("lists options it cannot see into, which may name a user", () => {
    const source = `ctx.services.collections.createEntry(slug, data, opts);`;
    const { output, unrewritable } = runPlugin(source);
    expect(output).toBe(source);
    expect(unrewritable.map(site => site.reason)).toEqual([
      "its options are held in a variable, which may name a user",
    ]);
    expect(
      runPlugin(
        `ctx.services.collections.createEntry(slug, data, { ...opts });`
      ).unrewritable.map(site => site.reason)
    ).toEqual(["its options spread in a value, which may name a user"]);
  });

  it("lists the collection service's own methods on an object not reached through .services", () => {
    // Likely the service handed on, but another API's object may share the
    // name and take different arguments, so it is listed, never rewritten.
    for (const source of [
      `await deps.collections.updateEntryInTransaction(tx, slug, id, data);`,
      `await collections.findEntryById(slug, id);`,
    ]) {
      const { output, unrewritable } = runPlugin(source);
      expect(output).toBe(source);
      expect(unrewritable).toHaveLength(1);
    }
    // One that already names its `as` needs nothing.
    const said = `await deps.collections.updateEntry(slug, id, data, { as: "system" });`;
    expect(runPlugin(said)).toMatchObject({ output: said, unrewritable: [] });
    // A name any API could have is not even listed.
    for (const source of [
      `await deps.collections.count(slug, where);`,
      `await deps.media.delete(id);`,
    ]) {
      const result = runPlugin(source);
      expect(result.output).toBe(source);
      expect(result.unrewritable).toEqual([]);
    }
  });

  it("rewrites a service the file binds from ctx.services", () => {
    const source = [
      "const { collections, media: files } = ctx.services;",
      "await collections.createEntry(slug, data);",
      "await files.delete(id);",
      "const direct = ctx.services.collections;",
      "await direct.listEntries(slug);",
    ].join("\n");
    expect(runPlugin(source).output).toBe(
      [
        "const { collections, media: files } = ctx.services;",
        'await collections.createEntry(slug, data, { as: "system" });',
        'await files.delete(id, { as: "system" });',
        "const direct = ctx.services.collections;",
        'await direct.listEntries(slug, undefined, { as: "system" });',
      ].join("\n")
    );
  });

  it("rewrites a service call only on a plugin's own context, and lists one on anything else", () => {
    // Another API's container, in a file importing something of Nextly's:
    // its arguments are not Nextly's to change.
    const other = `import { Button } from "@nextlyhq/ui";\nawait client.services.users.findById(id);`;
    const listed = run(other);
    expect(listed.output).toBe(other);
    expect(listed.rewritten).toEqual([]);
    expect(listed.unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("plugin's context"),
    ]);
    // A context typed as the plugin's, a hook's parameter inside
    // `definePlugin`, and a name a hook saved it under.
    for (const [source, expected] of [
      [
        `import type { PluginContext } from "nextly";\nexport const read = (ctx: PluginContext) => ctx.services.users.findById(id, {});`,
        `import type { PluginContext } from "nextly";\nexport const read = (ctx: PluginContext) => ctx.services.users.findById(id, { as: "system" });`,
      ],
      [
        `import { definePlugin } from "nextly";\nexport default definePlugin({ init(context) { return context.services.users.findById(id, {}); } });`,
        `import { definePlugin } from "nextly";\nexport default definePlugin({ init(context) { return context.services.users.findById(id, { as: "system" }); } });`,
      ],
      [
        `import { definePlugin } from "nextly";\nlet saved;\nexport default definePlugin({ init(captured) { saved = captured; } });\nexport const read = () => saved.services.media.findById(id, {});`,
        `import { definePlugin } from "nextly";\nlet saved;\nexport default definePlugin({ init(captured) { saved = captured; } });\nexport const read = () => saved.services.media.findById(id, { as: "system" });`,
      ],
    ]) {
      expect(run(source).output, source).toBe(expected);
    }
    // Only a hook the definition holds is handed the context: a callback
    // inside a hook is handed whatever its own caller passes, so a call on
    // its parameter is listed, never given trust.
    const nested = `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { clients.map(client => client.services.users.findById(id)); } });`;
    const inner = run(nested);
    expect(inner.output).toBe(nested);
    expect(inner.rewritten).toEqual([]);
    expect(inner.unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("plugin's context"),
    ]);
    // A callback whose parameter takes the hook's name is not the context:
    // the name is declared twice, so neither is read as the context.
    const shadowed = `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { clients.map(ctx => ctx.services.users.findById(id)); } });`;
    const inShadow = run(shadowed);
    expect(inShadow.output).toBe(shadowed);
    expect(inShadow.rewritten).toEqual([]);
    expect(inShadow.unrewritable).toHaveLength(1);
    // The same for a second name for the container, or a service, that a
    // callback's parameter shadows: the call is listed, never given trust.
    for (const source of [
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { const s = ctx.services; clients.map(s => s.users.findById(id)); } });`,
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { const users = ctx.services.users; clients.map(users => users.findById(id)); } });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(unrewritable, source).toHaveLength(1);
    }
    // A name given a second value (`s = client.services`) may hold either.
    const reassigned = `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { let s = ctx.services; s = client.services; s.users.findById(id, {}); } });`;
    expect(run(reassigned).output).toBe(reassigned);
    expect(run(reassigned).unrewritable).toHaveLength(1);
    // So may the context itself, given another value (`ctx = client`).
    const contextReassigned = `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { ctx = client; ctx.services.users.findById(id, {}); } });`;
    expect(run(contextReassigned).output).toBe(contextReassigned);
    expect(run(contextReassigned).unrewritable).toHaveLength(1);
    // A second name for a service is the service, as surely as the first.
    expect(
      runPlugin(
        `const media = ctx.services.media;\nconst files = media;\nawait files.findById(id, {});`
      ).output
    ).toBe(
      `const media = ctx.services.media;\nconst files = media;\nawait files.findById(id, { as: "system" });`
    );
    // A hook held deeper in the definition, in an object or a list, is.
    expect(
      run(
        `import { definePlugin } from "nextly";\nexport default definePlugin({ hooks: [{ run: ctx => ctx.services.users.findById(id) }] });`
      ).output
    ).toBe(
      `import { definePlugin } from "nextly";\nexport default definePlugin({ hooks: [{ run: ctx => ctx.services.users.findById(id, { as: "system" }) }] });`
    );
  });

  it("binds a name whatever order the file declares it in", () => {
    // A function's body is read before a declaration further down: the
    // container's second name, or the shared instance's, is still found.
    expect(
      runPlugin(
        "function read() {\n  const media = s.media;\n  return media.findById(id, {});\n}\nconst s = ctx.services;"
      ).output
    ).toBe(
      'function read() {\n  const media = s.media;\n  return media.findById(id, { as: "system" });\n}\nconst s = ctx.services;'
    );
    expect(
      run(
        'function read() {\n  const again = api;\n  return again.find({ collection: "a" });\n}\nconst api = nextly;'
      ).output
    ).toBe(
      'function read() {\n  const again = api;\n  return again.find({ overrideAccess: true, collection: "a" });\n}\nconst api = nextly;'
    );
  });

  it("reads a service off a second name for the services container as off ctx.services", () => {
    // Each pair: the source, and what the same call through `ctx.services`
    // comes to.
    for (const [source, expected] of [
      [
        "const pluginServices = ctx.services;\nawait pluginServices.media.findById(id, {});",
        'const pluginServices = ctx.services;\nawait pluginServices.media.findById(id, { as: "system" });',
      ],
      [
        "const { services: s } = ctx;\nawait s.collections.createEntry(slug, data);",
        'const { services: s } = ctx;\nawait s.collections.createEntry(slug, data, { as: "system" });',
      ],
      [
        "const s = ctx.services;\nconst again = s;\nawait again.users.findById(id, {});",
        'const s = ctx.services;\nconst again = s;\nawait again.users.findById(id, { as: "system" });',
      ],
      [
        "const s = ctx.services;\nconst { media } = s;\nawait media.findById(id, {});",
        'const s = ctx.services;\nconst { media } = s;\nawait media.findById(id, { as: "system" });',
      ],
      [
        "const s = ctx.services;\nconst files = s.media;\nawait files.findById(id, {});",
        'const s = ctx.services;\nconst files = s.media;\nawait files.findById(id, { as: "system" });',
      ],
    ]) {
      expect(runPlugin(source).output, source).toBe(expected);
    }
    // In a file importing nothing from Nextly it is listed, as a call
    // through `.services` there is: it may be another API's.
    const elsewhere =
      "const s = client.services;\nawait s.users.findById(id, {});";
    const { output, unrewritable } = run(elsewhere);
    expect(output).toBe(elsewhere);
    expect(unrewritable).toHaveLength(1);
  });

  it("lists calls on a service name bound with a default, which may hold the default", () => {
    for (const source of [
      "const { media = fallback } = ctx.services;\nawait media.findById(id);",
      "const { media: files = fallback } = ctx.services;\nawait files.findById(id);",
    ]) {
      const { output, rewritten, unrewritable } = runPlugin(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("bound with a default")]);
    }
    // Bound with none, it is the plugin's service, and is rewritten.
    expect(
      runPlugin("const { media } = ctx.services;\nawait media.findById(id);")
        .output
    ).toBe(
      'const { media } = ctx.services;\nawait media.findById(id, { as: "system" });'
    );
  });

  it("lists a versions call, whose options sit in no one place", () => {
    const source = `await ctx.services.versions.restore(ref, 3, options);`;
    const { output, unrewritable } = runPlugin(source);
    expect(output).toBe(source);
    expect(unrewritable.map(site => site.call)).toEqual([
      "ctx.services.versions.restore",
    ]);
  });

  it("reads each method's options where the service takes them", () => {
    // A transactional write's options sit one place further out.
    expect(
      runPlugin(
        `ctx.services.collections.createEntryInTransaction(tx, slug, data);`
      ).output
    ).toBe(
      `ctx.services.collections.createEntryInTransaction(tx, slug, data, { as: "system" });`
    );
    // A read on a transaction takes them after `listEntries`' own arguments.
    expect(
      runPlugin(
        `ctx.services.collections.listEntriesInTransaction(tx, slug, query);`
      ).output
    ).toBe(
      `ctx.services.collections.listEntriesInTransaction(tx, slug, query, { as: "system" });`
    );
    // A folder's update takes them after its id and changes.
    expect(
      runPlugin(`ctx.services.media.updateFolder(id, changes);`).output
    ).toBe(`ctx.services.media.updateFolder(id, changes, { as: "system" });`);
  });
});

describe("a file", () => {
  it("that does not parse is reported, not changed", () => {
    expect(
      rewriteCheckedServerCalls(`nextly.find({ `, "broken.ts", parse)
    ).toMatchObject({ unreadable: expect.any(String) });
  });

  it("with JSX is read as JSX", () => {
    const source = `const list = <List items={await nextly.find({ collection: "a" })} />;`;
    expect(run(source, "page.tsx").output).toContain(
      `nextly.find({ overrideAccess: true, collection: "a" })`
    );
  });
});

describe("access the codemod cannot be sure of", () => {
  /** The reasons a run lists, in order. */
  const reasons = (source: string): (string | undefined)[] =>
    run(source).unrewritable.map(site => site.reason);

  it("lists an access option whose value may be undefined, and leaves a literal one", () => {
    // An undefined value followed the old trusted default and is checked now,
    // so only a value that cannot be undefined says who the call is made as.
    for (const source of [
      `await nextly.find({ collection: "posts", overrideAccess: maybe });`,
      `await nextly.find({ collection: "posts", overrideAccess: undefined });`,
      `await nextly.find({ collection: "posts", principal: maybe });`,
      `await ctx.services.collections.createEntry(slug, data, { as: role });`,
      `await ctx.services.collections.createEntry(slug, data, { principal: who });`,
      `import { Nextly } from "nextly";\nconst api = new Nextly({ overrideAccess: flag });`,
    ]) {
      const { output, rewritten } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(reasons(source), source).toEqual([
        expect.stringContaining("may be undefined"),
      ]);
    }
    for (const source of [
      `await nextly.find({ collection: "posts", overrideAccess: false });`,
      `await ctx.services.collections.createEntry(slug, data, { as: "user", user });`,
      `import { Nextly } from "nextly";\nconst api = new Nextly({ overrideAccess: true });`,
    ]) {
      expect(run(source).output, source).toBe(source);
      expect(reasons(source), source).toEqual([]);
    }
  });

  it("reads an import of `nextly` as the Direct API only from Nextly's own package", () => {
    const elsewhere = [
      `import { nextly as cms } from "other-library";`,
      `await cms.find({ collection: "posts" });`,
    ].join("\n");
    expect(run(elsewhere).output).toBe(elsewhere);
    expect(run(elsewhere).rewritten).toEqual([]);
    const own = [
      `import { nextly as cms } from "nextly";`,
      `await cms.find({ collection: "posts" });`,
    ].join("\n");
    expect(run(own).output).toContain(
      `cms.find({ overrideAccess: true, collection: "posts" })`
    );
  });

  it("lists, rather than rewrites, calls on a name that also names something else in the file", () => {
    const source = [
      `const api = nextly;`,
      `await api.find({ collection: "posts" });`,
      `function elsewhere(api: Store) {`,
      `  return api.find({ where: 1 });`,
      `}`,
    ].join("\n");
    const { output, rewritten, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(rewritten).toEqual([]);
    expect(unrewritable.map(site => site.line)).toEqual([2, 4]);
    expect(unrewritable[0]?.reason).toContain("also names something else");
  });

  it("lists, rather than rewrites, calls on a service name that also names something else in the file", () => {
    const source = [
      `const { media } = ctx.services;`,
      `await media.findById(id, {});`,
      `function elsewhere(media: Library) {`,
      `  return media.findById(id);`,
      `}`,
    ].join("\n");
    const { output, rewritten, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(rewritten).toEqual([]);
    expect(unrewritable.map(site => site.line)).toEqual([2, 4]);
    expect(unrewritable[0]?.reason).toContain("also names something else");
  });

  it("lists a `nextly` it cannot place: a parameter, a member, or another module's", () => {
    for (const source of [
      `function loadSettings({ nextly }) {\n  return nextly.findSingle({ slug: "s" });\n}`,
      `const read = (nextly: Nextly) => nextly.find({ collection: "a" });`,
      `await deps.nextly.find({ collection: "a" });`,
      `import { nextly } from "@/lib/nextly";\nawait nextly.find({ collection: "a" });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(unrewritable, source).toHaveLength(1);
    }
    // A hook's `req.nextly` is the shared instance, and stays rewritten.
    expect(
      run(`(req.nextly as Nextly).create({ collection: "a", data: {} });`)
        .output
    ).toBe(
      `(req.nextly as Nextly).create({ overrideAccess: true, collection: "a", data: {} });`
    );
  });

  it("lists, rather than rewrites, calls through a name holding a `nextly` passed in", () => {
    // `deps.nextly` may be another library's member or an instance of the
    // site's own, held under a name as surely as written inline.
    for (const source of [
      `const api = deps.nextly;\nawait api.find({ collection: "a" });`,
      `const api = deps.nextly;\nconst again = api;\nawait again.find({ collection: "a" });`,
      `let api;\napi = this.nextly;\nawait api.users.find({});`,
      `const api = deps.nextly as Nextly;\nawait api.findSingle({ slug: "s" });`,
      `const media = deps.nextly.media;\nawait media.find({});`,
      `const { users } = deps.nextly;\nawait users.find({});`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("a `nextly` passed in")]);
    }
    // A request's `nextly` is the shared instance, under any name.
    for (const holder of ["req", "request", "args.req"]) {
      const source = `const api = ${holder}.nextly;\nawait api.find({ collection: "a" });`;
      expect(run(source).output, source).toBe(
        `const api = ${holder}.nextly;\nawait api.find({ overrideAccess: true, collection: "a" });`
      );
    }
  });

  it("follows a request's `nextly` taken out by destructuring, under any name", () => {
    // The shared instance, as `req.nextly` is: rewritten, never passed over.
    for (const [source, expected] of [
      [
        `const { nextly: api } = req;\nawait api.create({ collection: "a", data });`,
        `const { nextly: api } = req;\nawait api.create({ overrideAccess: true, collection: "a", data });`,
      ],
      [
        `const { nextly } = args.req;\nawait nextly.find({ collection: "a" });`,
        `const { nextly } = args.req;\nawait nextly.find({ overrideAccess: true, collection: "a" });`,
      ],
      [
        `const hook = async ({ req: { nextly: cms } }) => {\n  await cms.update({ collection: "a", id, data });\n};`,
        `const hook = async ({ req: { nextly: cms } }) => {\n  await cms.update({ overrideAccess: true, collection: "a", id, data });\n};`,
      ],
      [
        `async function afterChange({ request: { nextly } }) {\n  await nextly.count({ collection: "a" });\n}`,
        `async function afterChange({ request: { nextly } }) {\n  await nextly.count({ overrideAccess: true, collection: "a" });\n}`,
      ],
    ]) {
      const { output, unrewritable } = run(source);
      expect(output, source).toBe(expected);
      expect(unrewritable, source).toEqual([]);
    }
    // With a default, the name may hold the default, which is not Nextly's;
    // off anything but a request, it is a `nextly` passed in. Each is listed.
    for (const source of [
      `const { nextly: api = fallback } = req;\nawait api.find({ collection: "a" });`,
      `const { nextly: api } = deps;\nawait api.find({ collection: "a" });`,
      `const { nextly: { users } } = deps;\nawait users.find({});`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("a `nextly` passed in")]);
    }
    // A namespace taken off a request's `nextly` is listed, as one taken off
    // `req.nextly` is.
    const namespace = `const { nextly: { users } } = req;\nawait users.find({});`;
    expect(run(namespace).output).toBe(namespace);
    expect(run(namespace).unrewritable).toHaveLength(1);
  });

  it("lists, rather than misses, a handle it cannot follow", () => {
    for (const source of [
      `const api = await getCms();\nawait api.findSingle({ slug: "s" });`,
      // A module, so `await (…)` is an await and not a call to `await`.
      `export {};\nawait (await instance()).find({ collection: "a" });`,
      `const { users } = nextly;\nawait users.find({});`,
      `const media = nextly.media;\nawait media.find({});`,
      `await ctx.services.collections[op](slug, data);`,
      `await nextly.users[op]({});`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(unrewritable, source).toHaveLength(1);
      expect(unrewritable[0]?.reason, source).not.toContain("`await()`");
    }
  });

  it("reaches workflows.settings, a namespace inside workflows", () => {
    expect(run(`await nextly.workflows.settings.read({});`).output).toBe(
      `await nextly.workflows.settings.read({ overrideAccess: true });`
    );
  });

  it("lists the shared instance's calls when another file configures it", () => {
    const source = `await nextly.find({ collection: "a" });`;
    const result = rewriteCheckedServerCalls(source, "app/page.ts", parse, {
      sharedConfiguredIn: "instrumentation.ts",
    });
    if ("unreadable" in result) throw new Error(result.unreadable);
    expect(result.output).toBe(source);
    expect(result.unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("instrumentation.ts"),
    ]);
  });

  it("says a users or media call naming a user ran as the system, unlike a collections call", () => {
    const users = run(`await ctx.services.users.findById(id, { user });`);
    expect(users.unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("ran as the system"),
    ]);
    const entries = run(
      `await ctx.services.collections.createEntry(slug, data, { user });`
    );
    expect(entries.unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("if the user can be absent"),
    ]);
  });

  it("follows the Nextly constructor through an alias or a namespace import", () => {
    expect(
      run(
        `import { Nextly as CMS } from "nextly";\nconst api = new CMS();\nawait api.find({ collection: "a" });`
      ).output
    ).toBe(
      `import { Nextly as CMS } from "nextly";\nconst api = new CMS({ overrideAccess: true });\nawait api.find({ collection: "a" });`
    );
    expect(
      run(`import * as N from "nextly";\nconst api = new N.Nextly({ secret });`)
        .output
    ).toBe(
      `import * as N from "nextly";\nconst api = new N.Nextly({ overrideAccess: true, secret });`
    );
    // Another module's `Nextly` is not the Direct API's.
    const elsewhere = `import { Nextly } from "other-library";\nconst api = new Nextly();`;
    expect(run(elsewhere).output).toBe(elsewhere);
  });

  it("follows a getter imported from Nextly under another name", () => {
    const imports = [
      `import { requireNextly as getCms } from "nextly/runtime";`,
      `import { getNextly as boot, getCachedNextly as cached } from "nextly";`,
    ];
    const shared = [
      ...imports,
      `await getCms().create({ collection: "a", data });`,
      `const api = await boot({ config });`,
      `await api.find({ collection: "a" });`,
      `await (await cached()).users.find({ limit: 1 });`,
    ].join("\n");
    expect(run(shared).rewritten.map(site => site.call)).toEqual([
      "getCms().create",
      "api.find",
      "(await cached()).users.find",
    ]);
    // The alias of `requireNextly` keeps what the getter's arguments mean:
    // `(config)` is an instance whose default is set elsewhere, and asking it
    // for trust as its default now throws.
    const configured = [
      ...imports,
      `await getCms(config).find({ collection: "a" });`,
      `const trusted = getCms({ overrideAccess: true });`,
    ].join("\n");
    const { output, unrewritable } = run(configured);
    expect(output).toBe(configured);
    expect(unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("`requireNextly(config)`'s instance"),
      expect.stringContaining("`requireNextly(defaults)`"),
      expect.stringContaining("`requireNextly({ overrideAccess: true })`"),
    ]);
    // The same alias of another module's function is not a getter.
    const elsewhere = `import { requireNextly as getCms } from "other-library";\nawait getCms().find({ collection: "a" });`;
    const other = run(elsewhere);
    expect(other.output).toBe(elsewhere);
    expect(other.rewritten).toEqual([]);
  });

  it("rewrites a service call only in a file that imports from Nextly, and lists one elsewhere", () => {
    // Another API shaped like a plugin's services, in a file importing
    // nothing from Nextly: its arguments are not Nextly's to change.
    for (const source of [
      `import { client } from "./api-client";\nawait client.services.users.findById(id);`,
      `import { client } from "./api-client";\nconst { media } = client.services;\nawait media.delete(id);`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("imports nothing from Nextly")]);
    }
    // A plugin's file imports from Nextly, a type import included, and holds
    // the plugin's own context.
    for (const line of [
      `import type { PluginContext } from "@nextlyhq/plugin-sdk";`,
      `import { defineCollection } from "nextly/config";`,
      `import { getNextly } from "nextly";`,
    ]) {
      const held = `${line}\ndeclare const ctx: PluginContext;`;
      expect(
        run(`${held}\nawait ctx.services.users.findById(id);`).output,
        line
      ).toBe(
        `${held}\nawait ctx.services.users.findById(id, { as: "system" });`
      );
      // A `ctx` the file never ties to a plugin's context is listed.
      const unknown = `${line}\nawait ctx.services.users.findById(id);`;
      expect(run(unknown).output, line).toBe(unknown);
      expect(
        run(unknown).unrewritable.map(site => site.reason),
        line
      ).toEqual([expect.stringContaining("plugin's context")]);
    }
  });

  it("lists, rather than rewrites, calls through a getter's name that is not Nextly's", () => {
    // Another library's `getNextly`, a function of the file's own, or a
    // client's member of that name: what it returns is not known to be the
    // Direct API, so its calls' options are not Nextly's to change.
    for (const source of [
      `import { getNextly } from "./sdk";\nconst api = await getNextly();\nawait api.find({ collection: "a" });`,
      `function requireNextly() { return store; }\nawait requireNextly().update({ collection: "a", id, data });`,
      `await client.getNextly().find({ collection: "a" });`,
      `const cms = await getCachedNextly();\nconst again = cms;\nawait again.findByID({ collection: "a", id });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("returns")]);
    }
    // The same calls on a getter imported from Nextly are rewritten.
    expect(
      run(
        `import { getNextly } from "nextly";\nconst api = await getNextly();\nawait api.find({ collection: "a" });`
      ).rewritten.map(site => site.call)
    ).toEqual(["api.find"]);
  });

  it("rewrites only a Nextly constructor the file imports from Nextly", () => {
    // A class of the file's own named `Nextly`, or one used without an
    // import, is not the Direct API's: its options are left as they are.
    for (const source of [
      `class Nextly { constructor(options?: object) {} }\nconst api = new Nextly();`,
      `const api = new Nextly({ secret });`,
    ]) {
      expect(run(source).output, source).toBe(source);
      expect(run(source).rewritten, source).toEqual([]);
    }
  });

  it("lists a Direct API call on a name imported from a module of the site's own", () => {
    // `@/lib/cms` may export the shared instance under a name of its own,
    // which this file cannot see: such a call is listed, never left unseen.
    for (const source of [
      `import { cms } from "@/lib/cms";\nawait cms.find({ collection: "posts" });`,
      `import cms from "@/lib/cms";\nawait cms.findByID({ collection: "posts", id });`,
      `import * as site from "@/lib/cms";\nawait site.findSingle({ slug: "settings" });`,
      `import { cms } from "@/lib/cms";\nawait cms.users.find({ limit: 1 });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("imported from `@/lib/cms`")]);
    }
    // Another library's method of a shared name, asked of no collection or
    // Single, is left alone, as on any other object.
    for (const source of [
      `import _ from "lodash";\n_.find(items, match);`,
      `import { db } from "./db";\nawait db.find(query);`,
    ]) {
      const { output, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(unrewritable, source).toEqual([]);
    }
  });

  it("reads a getter by where its name comes from, not by the file it is in", () => {
    // In a file that imports from Nextly for another reason, a function of
    // its own named `getNextly`, another object's `getNextly`, or a parameter
    // shadowing the imported getter is not the Direct API's getter.
    for (const source of [
      `import type { NextlyConfig } from "nextly/config";\nfunction getNextly() { return store; }\nawait getNextly().find({ collection: "a" });`,
      `import type { NextlyConfig } from "nextly/config";\nawait client.getNextly().find({ collection: "a" });`,
      `import { getNextly } from "nextly";\nfunction load(getNextly) { return getNextly().find({ collection: "a" }); }`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("returns")]);
    }
    // Found: a getter imported from Nextly, the helper `nextly init` writes,
    // and a getter of a whole-module import of Nextly.
    for (const [source, call] of [
      [
        `import { requireNextly } from "nextly/runtime";\nawait requireNextly().find({ collection: "a" });`,
        "requireNextly().find",
      ],
      [
        `import { getNextlyInstance } from "@/lib/nextly";\nawait (await getNextlyInstance()).find({ collection: "a" });`,
        "(await getNextlyInstance()).find",
      ],
      [
        `import * as runtime from "nextly/runtime";\nawait runtime.requireNextly().find({ collection: "a" });`,
        "runtime.requireNextly().find",
      ],
    ]) {
      expect(
        run(source).rewritten.map(site => site.call),
        source
      ).toEqual([call]);
    }
  });

  it("takes getNextlyInstance as the site's helper only when it comes from a module of the site's own", () => {
    // Imported from a package, it is another library's function of that
    // name: what it returns is listed as any unknown function's result is.
    for (const source of [
      `import { getNextlyInstance } from "some-sdk";\nconst api = await getNextlyInstance();\nawait api.find({ collection: "a" });`,
      `import { getNextlyInstance } from "@acme/cms";\nawait (await getNextlyInstance()).findSingle({ slug: "s" });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(unrewritable, source).toHaveLength(1);
    }
    // From the site's own module, under an alias or a relative path, it is
    // the helper `nextly init` writes.
    for (const module of ["@/lib/nextly", "../lib/nextly", "~/lib/nextly"]) {
      const source = `import { getNextlyInstance } from "${module}";\nawait (await getNextlyInstance()).find({ collection: "a" });`;
      expect(run(source).output, source).toBe(
        `import { getNextlyInstance } from "${module}";\nawait (await getNextlyInstance()).find({ overrideAccess: true, collection: "a" });`
      );
    }
  });

  it("sees a name declared again through any pattern, and lists, rather than rewrites, its calls", () => {
    // An array, a rest, a default or a nested pattern declares a name as
    // surely as a plain parameter does: which binding a call reaches is not
    // known here, so its calls are listed.
    for (const source of [
      `import { nextly as api } from "nextly";\nfunction f([api]) { return api.find({ collection: "a" }); }`,
      `import { nextly as api } from "nextly";\nfunction f(...api) { return api.find({ collection: "a" }); }`,
      `import { nextly as api } from "nextly";\nfunction f(api = other) { return api.find({ collection: "a" }); }`,
      `import { nextly as api } from "nextly";\nfunction f({ deps: { api } }) { return api.find({ collection: "a" }); }`,
      `import { nextly as api } from "nextly";\nconst [api2, api] = pair;\nawait api.find({ collection: "a" });`,
      `import { nextly as api } from "nextly";\ntry { run(); } catch ([api]) { await api.find({ collection: "a" }); }`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("also names something else")]);
    }
  });

  it("lists a construction whose Nextly name the file also declares as something else", () => {
    // A parameter, a variable, a function or a class of that name may be
    // what a given `new` reaches: the file is read as a whole, not scope by
    // scope, so such constructions are listed, never rewritten.
    for (const source of [
      `import { Nextly as CMS } from "nextly";\nfunction make(CMS) { return new CMS(); }`,
      `import { Nextly } from "nextly";\nfunction make() { const Nextly = Other; return new Nextly({ a }); }`,
      `import { Nextly } from "nextly";\nclass Wrapper { make() { class Nextly {} return new Nextly(); } }`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("also names something else")]);
    }
  });

  it("lists requireNextly asked for trust as its default, which now throws", () => {
    const source = `import { requireNextly } from "nextly/runtime";\nconst api = requireNextly({ overrideAccess: true });\nawait api.find({ collection: "a", overrideAccess: true });`;
    const { output, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("INVALID_INPUT"),
    ]);
    expect(unrewritable[0]?.line).toBe(2);
  });

  it("lists requireNextly with defaults it cannot read, or naming a person, which may now throw", () => {
    // The shared instance refuses trust, a `user` and an `actor` as its
    // default: options held in a name, spread in, or naming a person may
    // throw at the call, before anything downstream runs.
    for (const [options, names] of [
      ["defaults", "INVALID_INPUT"],
      ["{ ...defaults }", "INVALID_INPUT"],
      ["{ user: admin }", "user"],
      ["{ actor: scope }", "actor"],
    ]) {
      const source = `import { requireNextly } from "nextly/runtime";\nexport const api = requireNextly(${options});`;
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => [site.line, site.reason]),
        source
      ).toEqual([[2, expect.stringContaining(names)]]);
    }
    // A checked default, or none, throws nothing.
    for (const options of ["{ overrideAccess: false }", ""]) {
      const source = `import { requireNextly } from "nextly/runtime";\nexport const api = requireNextly(${options});`;
      expect(run(source).unrewritable, source).toEqual([]);
    }
  });
});
