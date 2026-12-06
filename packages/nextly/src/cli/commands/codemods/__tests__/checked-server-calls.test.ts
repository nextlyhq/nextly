/**
 * The `checked-server-calls` codemod over each shape of call a site writes.
 *
 * It rewrites only what its syntax makes certain and lists the rest. What
 * separates it from a plausible broken one:
 * - trust put after the call's own options, so it overrides one already set (the
 *   explicit-false and spread cases);
 * - a call naming a `user` left trusted-looking but checked (the Direct API
 *   one must gain trust, the service one must not);
 * - a call through a second name, a reassigned or shadowed name, or options it
 *   cannot read, given trust instead of listed: each such shape is asserted
 *   LISTED, unchanged, never left silent;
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

function read(source: string, file = "app/page.ts"): CodemodResult {
  const result = rewriteCheckedServerCalls(source, file, parse);
  if ("unreadable" in result) throw new Error(result.unreadable);
  return result;
}

/** What a site's file imports the shared instance by, as it must to call it. */
const NEXTLY_IMPORT = `import { nextly } from "nextly";\n`;

/**
 * Run `source` as a site's file. One that imports nothing itself imports the
 * shared instance first, as a site's file must to call it; output and lines
 * are `source`'s own.
 */
function run(source: string, file = "app/page.ts"): CodemodResult {
  if (/^\s*import\s/m.test(source)) return read(source, file);
  const result = read(NEXTLY_IMPORT + source, file);
  expect(result.output.startsWith(NEXTLY_IMPORT)).toBe(true);
  const own = <Site extends { line: number }>(site: Site): Site => ({
    ...site,
    line: site.line - 1,
  });
  return {
    output: result.output.slice(NEXTLY_IMPORT.length),
    rewritten: result.rewritten.map(own),
    unrewritable: result.unrewritable.map(own),
  };
}

/**
 * What a plugin's file wraps a fixture in: an import from Nextly, and a hook
 * of its definition, whose parameter `ctx` is the plugin's own context.
 */
const PLUGIN_OPEN = `import { definePlugin } from "nextly";\nexport default definePlugin({ async init(ctx) {\n`;
const PLUGIN_CLOSE = `\n} });\n`;

/** How many lines {@link PLUGIN_OPEN} adds before a fixture's own. */
const PLUGIN_OPEN_LINES = PLUGIN_OPEN.split("\n").length - 1;

/**
 * Run `source` as the body of a plugin's hook, whose `ctx.services` is the
 * plugin's; output and lines are `source`'s own.
 */
function runPlugin(source: string): CodemodResult {
  const result = read(PLUGIN_OPEN + source + PLUGIN_CLOSE);
  expect(result.output.startsWith(PLUGIN_OPEN)).toBe(true);
  expect(result.output.endsWith(PLUGIN_CLOSE)).toBe(true);
  const own = <Site extends { line: number }>(site: Site): Site => ({
    ...site,
    line: site.line - PLUGIN_OPEN_LINES,
  });
  return {
    output: result.output.slice(
      PLUGIN_OPEN.length,
      result.output.length - PLUGIN_CLOSE.length
    ),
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
      expect.stringContaining("spread in"),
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
      ).toEqual([expect.stringContaining("cannot be read here")]);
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
      "await (await getCachedNextly()).findByID({ collection: 'a', id });",
      "export const hook = async ({ req }) => req.nextly!.create({ collection: 'a', data });",
      "await requireNextly().roles.find({ limit: 1 });",
      "await (await getNextlyInstance()).count({ collection: 'a' });",
    ].join("\n");
    const { rewritten } = run(source);
    expect(rewritten.map(site => site.call)).toEqual([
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
      // A second name for it is not followed: listed as any call the codemod
      // cannot be sure of.
      ["api.find", expect.stringContaining("can't tell")],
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
    expect(unrewritable[0]?.reason).toContain("can't tell");
  });

  it("lists, never rewrites, a call through a second name for the Direct API", () => {
    // Which value a second name holds is not followed: a call through one is
    // listed for a person, whatever it was given.
    const source = [
      'import { nextly as cms, getNextly } from "nextly";',
      "const alias = cms;",
      "let later;",
      "later = await getNextly();",
      "await cms.find({ collection: 'a' });",
      "await alias.find({ collection: 'a' });",
      "await later.find({ collection: 'a' });",
    ].join("\n");
    const { output, rewritten, unrewritable } = run(source);
    expect(output).toBe(source);
    expect(rewritten).toEqual([]);
    expect(unrewritable.map(site => [site.call, site.reason])).toEqual([
      ["cms.find", expect.stringContaining("can't tell")],
      ["alias.find", expect.stringContaining("can't tell")],
      ["later.find", expect.stringContaining("can't tell")],
    ]);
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
      ).toEqual([expect.stringContaining("spread in")]);
    }
    // Options it can read are still made trusted.
    expect(
      run(`import { Nextly } from "nextly";\nconst api = new Nextly({ db });`)
        .output
    ).toBe(
      `import { Nextly } from "nextly";\nconst api = new Nextly({ overrideAccess: true, db });`
    );
    const stated = `import { Nextly } from "nextly";\nconst api = new Nextly({ db, overrideAccess: false });`;
    expect(run(stated).output).toBe(stated);
    expect(run(stated).unrewritable).toEqual([]);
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
      runPlugin(`await ctx.services.media.delete(id, undefined);`).output
    ).toBe(`await ctx.services.media.delete(id, { as: "system" });`);
    // Destructured off the context, the services are not followed: listed.
    const destructured = `const { services } = ctx;\nawait services.media.delete(id, undefined);`;
    expect(runPlugin(destructured).output).toBe(destructured);
    expect(
      runPlugin(destructured).unrewritable.map(site => site.reason)
    ).toEqual([expect.stringContaining("can't tell")]);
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

  it("lists options whose keys are not all plain names, rather than read them", () => {
    // `{ ["user"]: editor }` names a person as surely as `{ user: editor }`;
    // a key that is not a plain name is not read, so the call is listed.
    for (const options of [
      `{ ["user"]: editor }`,
      `{ [key]: value }`,
      `{ [\`as\`]: "user", user }`,
      `{ "user": editor }`,
    ]) {
      const source = `ctx.services.collections.listEntries("posts", {}, ${options});`;
      const { output, rewritten, unrewritable } = runPlugin(source);
      expect(output, options).toBe(source);
      expect(rewritten, options).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        options
      ).toEqual([expect.stringContaining("not plain names")]);
    }
    for (const options of [
      `{ collection: "a", [key]: value }`,
      `{ collection: "a", ["user"]: editor }`,
    ]) {
      const direct = `await nextly.find(${options});`;
      expect(run(direct).output, options).toBe(direct);
      expect(
        run(direct).unrewritable.map(site => site.reason),
        options
      ).toEqual([expect.stringContaining("not plain names")]);
    }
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
    for (const source of [
      `ctx.services.collections.createEntry(slug, data, opts);`,
      `ctx.services.collections.createEntry(slug, data, { ...opts });`,
    ]) {
      const { output, unrewritable } = runPlugin(source);
      expect(output, source).toBe(source);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("cannot be read here")]);
    }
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

  it("lists, never rewrites, a service taken out of ctx.services or given a name of its own", () => {
    // Which service a name holds is not followed: each call is listed.
    const source = [
      "const { collections, media: files } = ctx.services;",
      "await collections.createEntry(slug, data);",
      "await files.delete(id);",
      "const direct = ctx.services.collections;",
      "await direct.listEntries(slug);",
      "const s = ctx.services;",
      "await s.users.findById(id, {});",
    ].join("\n");
    const { output, rewritten, unrewritable } = runPlugin(source);
    expect(output).toBe(source);
    expect(rewritten).toEqual([]);
    expect(unrewritable.map(site => [site.call, site.reason])).toEqual([
      ["collections.createEntry", expect.stringContaining("can't tell")],
      ["files.delete", expect.stringContaining("can't tell")],
      ["direct.listEntries", expect.stringContaining("can't tell")],
      ["s.users.findById", expect.stringContaining("can't tell")],
    ]);
  });

  it("rewrites a service call only on a hook's own context parameter, and lists one on anything else", () => {
    // Certain: a parameter typed `PluginContext`, or of a hook a definition
    // holds, deeper in an object or a list too.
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
        `import { definePlugin } from "nextly";\nexport default definePlugin({ hooks: [{ run: ctx => ctx.services.users.findById(id) }] });`,
        `import { definePlugin } from "nextly";\nexport default definePlugin({ hooks: [{ run: ctx => ctx.services.users.findById(id, { as: "system" }) }] });`,
      ],
    ]) {
      const result = run(source);
      expect(result.output, source).toBe(expected);
      expect(result.unrewritable, source).toEqual([]);
    }
    // Uncertain, each listed and left as written, never given trust: another
    // API's container; a callback inside a hook; a callback parameter that
    // takes the hook's name; a second name for the container or a service,
    // shadowed or given another value; the context given another value; a
    // name a hook saved the context under; a service's second name.
    for (const source of [
      `import { Button } from "@nextlyhq/ui";\nawait client.services.users.findById(id);`,
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { clients.map(client => client.services.users.findById(id)); } });`,
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { clients.map(ctx => ctx.services.users.findById(id)); } });`,
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { const s = ctx.services; clients.map(s => s.users.findById(id)); } });`,
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { const users = ctx.services.users; clients.map(users => users.findById(id)); } });`,
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { let s = ctx.services; s = client.services; s.users.findById(id, {}); } });`,
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { ctx = client; ctx.services.users.findById(id, {}); } });`,
      `import { definePlugin } from "nextly";\nlet saved;\nexport default definePlugin({ init(captured) { saved = captured; } });\nexport const read = () => saved.services.media.findById(id, {});`,
      `import { definePlugin } from "nextly";\nexport default definePlugin({ init(ctx) { const media = ctx.services.media; const files = media; return files.findById(id, {}); } });`,
      // `definePlugin` that is not Nextly's, or `PluginContext` that is not.
      `import type { NextlyConfig } from "nextly";\nfunction definePlugin(def) { return def.init(client); }\ndefinePlugin({ init(ctx) { return ctx.services.users.findById(id, {}); } });`,
      `import { definePlugin as make } from "nextly";\nexport default make({ init(ctx) { return ctx.services.users.findById(id, {}); } });`,
      `import type { NextlyConfig } from "nextly";\nimport type { PluginContext } from "./my-types";\nexport const read = (ctx: PluginContext) => ctx.services.users.findById(id, {});`,
      `import { definePlugin } from "nextly";\nfor (const ctx of clients) use(ctx);\nexport default definePlugin({ init(ctx) { return ctx.services.users.findById(id, {}); } });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell")]);
    }
  });

  it("lists a call through a name declared further down, never follows it", () => {
    for (const source of [
      "function read() {\n  const media = s.media;\n  return media.findById(id, {});\n}\nconst s = ctx.services;",
    ]) {
      const { output, unrewritable } = runPlugin(source);
      expect(output, source).toBe(source);
      expect(unrewritable, source).toHaveLength(1);
    }
    const direct =
      'function read() {\n  const again = api;\n  return again.find({ collection: "a" });\n}\nconst api = nextly;';
    expect(run(direct).output).toBe(direct);
    expect(run(direct).unrewritable).toHaveLength(1);
  });

  it("lists a call through a second name for the services container", () => {
    for (const source of [
      "const pluginServices = ctx.services;\nawait pluginServices.media.findById(id, {});",
      "const { services: s } = ctx;\nawait s.collections.createEntry(slug, data);",
      "const s = ctx.services;\nconst again = s;\nawait again.users.findById(id, {});",
      "const s = ctx.services;\nconst { media } = s;\nawait media.findById(id, {});",
      "const s = ctx.services;\nconst files = s.media;\nawait files.findById(id, {});",
    ]) {
      const { output, rewritten, unrewritable } = runPlugin(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell")]);
    }
    // In a file importing nothing from Nextly too: it may be another API's.
    const elsewhere =
      "const s = client.services;\nawait s.users.findById(id, {});";
    const { output, unrewritable } = read(elsewhere);
    expect(output).toBe(elsewhere);
    expect(unrewritable).toHaveLength(1);
  });

  it("lists calls on a service taken out of ctx.services, with a default or without", () => {
    for (const source of [
      "const { media = fallback } = ctx.services;\nawait media.findById(id);",
      "const { media: files = fallback } = ctx.services;\nawait files.findById(id);",
      "const { media } = ctx.services;\nawait media.findById(id);",
    ]) {
      const { output, rewritten, unrewritable } = runPlugin(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell")]);
    }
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
      `await ctx.services.collections.createEntry(slug, data, { as: role });`,
      `await ctx.services.collections.createEntry(slug, data, { principal: who });`,
    ]) {
      const { output, unrewritable } = runPlugin(source);
      expect(output, source).toBe(source);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("may be undefined")]);
    }
    for (const source of [
      `await nextly.find({ collection: "posts", overrideAccess: false });`,
      `import { Nextly } from "nextly";\nconst api = new Nextly({ overrideAccess: true });`,
    ]) {
      expect(run(source).output, source).toBe(source);
      expect(reasons(source), source).toEqual([]);
    }
    const stated = `await ctx.services.collections.createEntry(slug, data, { as: "user", user });`;
    expect(runPlugin(stated).output).toBe(stated);
    expect(runPlugin(stated).unrewritable).toEqual([]);
  });

  it("rewrites `nextly` only as imported from Nextly under its own name", () => {
    // Another library's `nextly` is left alone, unless the call is one only
    // the Direct API has or names a collection: then it is listed.
    const elsewhere = [
      `import { nextly as cms } from "other-library";`,
      `await cms.find({ where: 1 });`,
    ].join("\n");
    expect(run(elsewhere).output).toBe(elsewhere);
    expect(run(elsewhere).rewritten).toEqual([]);
    expect(run(elsewhere).unrewritable).toEqual([]);
    // Nextly's own under another name is a second name for it: listed.
    const renamed = [
      `import { nextly as cms } from "nextly";`,
      `await cms.find({ collection: "posts" });`,
    ].join("\n");
    expect(run(renamed).output).toBe(renamed);
    expect(run(renamed).unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("can't tell"),
    ]);
    // Never imported at all: not known to be Nextly's, so listed.
    const unimported = `await nextly.find({ collection: "posts" });`;
    expect(read(unimported).output).toBe(unimported);
    expect(read(unimported).unrewritable).toHaveLength(1);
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
    expect(unrewritable[0]?.reason).toContain("can't tell");
    // `nextly` itself, given another value in the file, is not certain.
    const twice = `function load(nextly) {\n  return nextly.find({ collection: "a" });\n}\nawait nextly.find({ collection: "b" });`;
    expect(run(twice).output).toBe(twice);
    expect(run(twice).unrewritable).toHaveLength(2);
  });

  it("lists, rather than rewrites, calls on a service name that also names something else in the file", () => {
    const source = [
      `const { media } = ctx.services;`,
      `await media.findById(id, {});`,
      `function elsewhere(media: Library) {`,
      `  return media.findById(id);`,
      `}`,
    ].join("\n");
    const { output, rewritten, unrewritable } = runPlugin(source);
    expect(output).toBe(source);
    expect(rewritten).toEqual([]);
    expect(unrewritable.map(site => site.line)).toEqual([2, 4]);
    expect(unrewritable[0]?.reason).toContain("can't tell");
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
    // A hook's `req.nextly` is the shared instance, and is rewritten.
    expect(
      run(
        `const hook = ({ req }) => (req.nextly as Nextly).create({ collection: "a", data: {} });`
      ).output
    ).toBe(
      `const hook = ({ req }) => (req.nextly as Nextly).create({ overrideAccess: true, collection: "a", data: {} });`
    );
    // A request the file does not take as a hook's parameter, or reaches as
    // a member, may hold any instance: listed.
    for (const source of [
      `const req = { nextly: new Nextly({ overrideAccess: false, user: editor }) };\nreq.nextly.find({ collection: "posts" });`,
      `await req.nextly.find({ collection: "posts" });`,
      `const hook = (args) => args.req.nextly.find({ collection: "posts" });`,
      `function hook({ req }) { return req.nextly.find({ collection: "posts" }); }\nfunction other(req) { return req.nextly.count({ collection: "posts" }); }`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(unrewritable.length, source).toBeGreaterThan(0);
      expect(
        unrewritable.every(site => site.reason?.includes("can't tell")),
        source
      ).toBe(true);
    }
  });

  it("lists, rather than rewrites, calls through a name holding a `nextly`, a request's included", () => {
    // Which instance a name holds is not followed: `deps.nextly` may be
    // another library's or an instance of the site's own, and a request's
    // `nextly` held under a name is a second name for it. Each is listed.
    for (const source of [
      `const api = deps.nextly;\nawait api.find({ collection: "a" });`,
      `const api = deps.nextly;\nconst again = api;\nawait again.find({ collection: "a" });`,
      `let api;\napi = this.nextly;\nawait api.users.find({});`,
      `const api = deps.nextly as Nextly;\nawait api.findSingle({ slug: "s" });`,
      `const media = deps.nextly.media;\nawait media.find({});`,
      `const { users } = deps.nextly;\nawait users.find({});`,
      `const api = req.nextly;\nawait api.find({ collection: "a" });`,
      `const api = args.req.nextly;\nawait api.find({ collection: "a" });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell")]);
    }
  });

  it("lists a request's `nextly` taken out by destructuring, under any name", () => {
    // A destructured handle is not followed: each call is listed, never
    // passed over and never given trust.
    for (const source of [
      `const { nextly: api } = req;\nawait api.create({ collection: "a", data });`,
      `const { nextly } = args.req;\nawait nextly.find({ collection: "a" });`,
      `const hook = async ({ req: { nextly: cms } }) => {\n  await cms.update({ collection: "a", id, data });\n};`,
      `async function afterChange({ request: { nextly } }) {\n  await nextly.count({ collection: "a" });\n}`,
      `const { nextly: api = fallback } = req;\nawait api.find({ collection: "a" });`,
      `const { nextly: api } = deps;\nawait api.find({ collection: "a" });`,
      `const { nextly: { users } } = deps;\nawait users.find({});`,
      `const { nextly: { users } } = req;\nawait users.find({});`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell")]);
    }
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
      const { output, rewritten, unrewritable } = source.includes("ctx.")
        ? runPlugin(source)
        : run(source);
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
    const source = `import { nextly } from "nextly";\nawait nextly.find({ collection: "a" });`;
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
    const users = runPlugin(`await ctx.services.users.findById(id, { user });`);
    expect(users.unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("ran as the system"),
    ]);
    const entries = runPlugin(
      `await ctx.services.collections.createEntry(slug, data, { user });`
    );
    expect(entries.unrewritable.map(site => site.reason)).toEqual([
      expect.stringContaining("if the user can be absent"),
    ]);
  });

  it("lists Nextly's constructor reached through an alias or a namespace import", () => {
    for (const source of [
      `import { Nextly as CMS } from "nextly";\nconst api = new CMS();`,
      `import * as N from "nextly";\nconst api = new N.Nextly({ secret });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell whether this builds")]);
    }
    // Another module's `Nextly` is not the Direct API's, and is left alone.
    const elsewhere = `import { Nextly } from "other-library";\nconst api = new Nextly();`;
    expect(run(elsewhere).output).toBe(elsewhere);
    expect(run(elsewhere).unrewritable).toEqual([]);
  });

  it("lists a call on a getter imported from Nextly under another name", () => {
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
    const result = run(shared);
    expect(result.output).toBe(shared);
    expect(result.rewritten).toEqual([]);
    expect(result.unrewritable.map(site => [site.call, site.reason])).toEqual([
      ["getCms().create", expect.stringContaining("can't tell")],
      ["api.find", expect.stringContaining("can't tell")],
      ["(await cached()).users.find", expect.stringContaining("can't tell")],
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
    // The same alias of another module's function is not a getter: a call
    // naming a collection on it is still listed, never rewritten.
    const elsewhere = `import { requireNextly as getCms } from "other-library";\nawait getCms().find({ collection: "a" });`;
    const other = run(elsewhere);
    expect(other.output).toBe(elsewhere);
    expect(other.rewritten).toEqual([]);
  });

  it("rewrites a service call only on a context parameter in a file that imports from Nextly", () => {
    // Another API shaped like a plugin's services, in a file importing
    // nothing from Nextly: listed, its arguments not Nextly's to change.
    for (const source of [
      `import { client } from "./api-client";\nawait client.services.users.findById(id);`,
      `import { client } from "./api-client";\nconst { media } = client.services;\nawait media.delete(id);`,
    ]) {
      const { output, rewritten, unrewritable } = read(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell")]);
    }
    // A plugin's file imports from Nextly, a type import included; its
    // context is a parameter typed `PluginContext`. A `ctx` that is no such
    // parameter (one declared, or never declared) is listed.
    for (const line of [
      `import type { PluginContext } from "@nextlyhq/plugin-sdk";`,
      `import { defineCollection, type PluginContext } from "nextly/config";`,
    ]) {
      const param = `${line}\nexport const read = (ctx: PluginContext) => ctx.services.users.findById(id);`;
      expect(read(param).output, line).toBe(
        param.replace("findById(id)", 'findById(id, { as: "system" })')
      );
      for (const held of [
        `${line}\ndeclare const ctx: PluginContext;\nawait ctx.services.users.findById(id);`,
        `${line}\nawait ctx.services.users.findById(id);`,
      ]) {
        expect(read(held).output, held).toBe(held);
        expect(
          read(held).unrewritable.map(site => site.reason),
          held
        ).toEqual([expect.stringContaining("can't tell")]);
      }
    }
  });

  it("lists, rather than rewrites, calls through a getter's name that is not Nextly's", () => {
    // Another library's `getNextly`, a function of the file's own, or a
    // client's member of that name: what it returns is not known to be the
    // Direct API, so its calls are listed, never given trust.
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
      ).toEqual([expect.stringContaining("can't tell")]);
    }
    // A call made directly on a getter imported from Nextly is rewritten.
    expect(
      run(
        `import { getNextly } from "nextly";\nawait (await getNextly()).find({ collection: "a" });`
      ).rewritten.map(site => site.call)
    ).toEqual(["(await getNextly()).find"]);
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
      ).toEqual([expect.stringContaining("can't tell")]);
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
    // shadowing the imported getter is not the Direct API's getter: listed.
    for (const source of [
      `import type { NextlyConfig } from "nextly/config";\nfunction getNextly() { return store; }\nawait getNextly().find({ collection: "a" });`,
      `import type { NextlyConfig } from "nextly/config";\nawait client.getNextly().find({ collection: "a" });`,
      `import { getNextly } from "nextly";\nfunction load(getNextly) { return getNextly().find({ collection: "a" }); }`,
      `import * as runtime from "nextly/runtime";\nawait runtime.requireNextly().find({ collection: "a" });`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell")]);
    }
    // Certain: a getter imported from Nextly under its own name, and the
    // helper `nextly init` writes.
    for (const [source, call] of [
      [
        `import { requireNextly } from "nextly/runtime";\nawait requireNextly().find({ collection: "a" });`,
        "requireNextly().find",
      ],
      [
        `import { getNextlyInstance } from "@/lib/nextly";\nawait (await getNextlyInstance()).find({ collection: "a" });`,
        "(await getNextlyInstance()).find",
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
    // An array, a rest, a default or a nested pattern gives a name a value as
    // surely as a plain parameter does: `nextly` given a second value is not
    // certain, and its calls are listed.
    for (const source of [
      `import { nextly } from "nextly";\nfunction f([nextly]) { return nextly.find({ collection: "a" }); }`,
      `import { nextly } from "nextly";\nfunction f(...nextly) { return nextly.find({ collection: "a" }); }`,
      `import { nextly } from "nextly";\nfunction f(nextly = other) { return nextly.find({ collection: "a" }); }`,
      `import { nextly } from "nextly";\nfunction f({ deps: { nextly } }) { return nextly.find({ collection: "a" }); }`,
      `import { nextly } from "nextly";\nconst [other, nextly2] = pair;\nlet x;\nx = nextly;\nawait x.find({ collection: "a" });`,
      `import { nextly } from "nextly";\ntry { run(); } catch ([nextly]) { await nextly.find({ collection: "a" }); }`,
      // A loop gives its target a value each turn.
      `import { nextly } from "nextly";\nfor (const nextly of clients) { await nextly.find({ collection: "posts" }); }`,
      `import { nextly } from "nextly";\nlet n;\nfor (n of clients) { await n.find({ collection: "posts" }); }`,
      // A second name copied from a shadowed one is not followed either.
      `import { nextly as api } from "nextly";\nfunction read(api) { const local = api; return local.find({ collection: "posts" }); }`,
    ]) {
      const { output, rewritten, unrewritable } = run(source);
      expect(output, source).toBe(source);
      expect(rewritten, source).toEqual([]);
      expect(
        unrewritable.map(site => site.reason),
        source
      ).toEqual([expect.stringContaining("can't tell")]);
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
      ).toEqual([expect.stringContaining("can't tell whether this builds")]);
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
