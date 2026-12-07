/**
 * The `checked-server-calls` report over each shape of call a site writes.
 *
 * It reports, and changes nothing. What separates it from a plausible broken
 * one:
 * - a call that may rely on the trusted default and is not reported (every
 *   shape a review raised against the earlier rewrite is here, each asserted
 *   reported);
 * - a request's instance (`req.nextly`) treated as safe to leave out;
 * - a call that already says who it is made as reported, or one that is not
 *   a server call at all (another object's `find`, a namespace the default
 *   does not judge);
 * - the wrong line, call or advice.
 */
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

import {
  CONSTRUCTION_EDIT,
  DIRECT_EDIT,
  DIRECT_NAMESPACES,
  SERVICE_EDIT,
  findCheckedServerCalls,
  type CallSite,
} from "../checked-server-calls";

/** The calls the report names in `source`. */
function found(source: string, file = "app/page.ts"): CallSite[] {
  const result = findCheckedServerCalls(source, file, parse);
  if ("unreadable" in result) throw new Error(result.unreadable);
  return result.calls;
}

/** The advice for each call the report names in `source`. */
const edits = (source: string): string[] =>
  found(source).map(site => site.edit);

/** What a site's file imports the shared instance by. */
const NEXTLY = `import { nextly } from "nextly";\n`;

/** A plugin's file: a hook of its definition, whose `ctx` is its context. */
const plugin = (body: string): string =>
  `import { definePlugin } from "nextly";\nexport default definePlugin({ async init(ctx) {\n${body}\n} });\n`;

describe("a Direct API call that may rely on the trusted default", () => {
  it("is reported with where it is, the call and what to do", () => {
    expect(
      found(`${NEXTLY}await nextly.find({ collection: "posts", limit: 5 });`)
    ).toEqual([{ line: 2, column: 7, call: "nextly.find", edit: DIRECT_EDIT }]);
  });

  it("is reported on the shared instance by every name a site reaches it through", () => {
    const source = [
      'import { getNextly, getCachedNextly } from "nextly";',
      'import { requireNextly } from "nextly/runtime";',
      'import { getNextlyInstance } from "@/lib/nextly";',
      'import { nextly } from "nextly";',
      "await nextly.users.find();",
      "await (await getCachedNextly()).findByID({ collection: 'a', id });",
      "await requireNextly().roles.find({ limit: 1 });",
      "await (await getNextlyInstance()).count({ collection: 'a' });",
      "await nextly.media.folders.list({});",
      "await nextly.workflows.settings.read({});",
      "await nextly.update({ collection: 'a', id, data, user });",
    ].join("\n");
    expect(found(source).map(site => site.call)).toEqual([
      "nextly.users.find",
      "(await getCachedNextly()).findByID",
      "requireNextly().roles.find",
      "(await getNextlyInstance()).count",
      "nextly.media.folders.list",
      "nextly.workflows.settings.read",
      "nextly.update",
    ]);
  });

  it("is reported, never left out, on a request's instance, whoever made it", () => {
    for (const source of [
      `export const hook = async ({ req }) => req.nextly.create({ collection: "logs", data });`,
      `const req = { nextly: new Nextly({ overrideAccess: false, user: editor }) };\nreq.nextly.find({ collection: "posts" });`,
      `const hook = (args) => args.req.nextly.find({ collection: "posts" });`,
      `const hook = async ({ request }) => request?.nextly?.count({ collection: "logs" });`,
    ]) {
      const calls = found(source).filter(site => site.call.includes("nextly"));
      expect(
        calls.map(site => site.edit),
        source
      ).toEqual([DIRECT_EDIT]);
    }
  });

  it("is not reported where its options already say who it is made as", () => {
    for (const source of [
      `nextly.find({ collection: "posts", overrideAccess: false, user });`,
      `nextly.find({ collection: "posts", overrideAccess: true });`,
      `nextly.find({ collection: "posts", principal: { kind: "person", id } });`,
      `nextly.find({ collection: "posts", principal: new Worker(id) });`,
    ]) {
      expect(found(NEXTLY + source), source).toEqual([]);
    }
  });

  it("is reported where an access option may be undefined, or the options cannot be read", () => {
    for (const source of [
      `nextly.find({ collection: "posts", overrideAccess: maybe });`,
      `nextly.find({ collection: "posts", overrideAccess: undefined });`,
      `nextly.find({ collection: "posts", principal: maybe });`,
      // A call, an await, `void`, `null` or a sequence may each be undefined
      // (or empty) when the call runs, so only an object written in place, or
      // one built with `new`, counts as stated.
      `nextly.find({ collection: "posts", principal: optionalPrincipal() });`,
      `nextly.find({ collection: "posts", principal: await loadPrincipal() });`,
      `nextly.find({ collection: "posts", principal: void 0 });`,
      `nextly.find({ collection: "posts", principal: null });`,
      `nextly.find({ collection: "posts", principal: (log(), maybe) });`,
      `nextly.find({ collection: "posts", principal: (maybe = next()) });`,
      `nextly.find({ collection: "posts", ["overrideAccess"]: true });`,
      `nextly.find({ collection: "posts", [key]: value });`,
      `nextly.find({ ...base, collection: "posts" });`,
      `nextly.create({ collection: "posts", data, overrideAccess: true, ...options });`,
      `nextly.create({ collection: "posts", data, overrideAccess: false, [key]: value });`,
      `nextly.findSingle(args);`,
      `nextly.find(...args);`,
    ]) {
      expect(edits(NEXTLY + source), source).toEqual([DIRECT_EDIT]);
    }
  });

  it("is reported nested in another call's options too", () => {
    expect(
      found(
        `${NEXTLY}nextly.find(pick(await nextly.count({ collection: "a" })));`
      ).map(site => site.call)
    ).toEqual(["nextly.find", "nextly.count"]);
  });

  it("is reported when its method is chosen at run time", () => {
    expect(edits(`${NEXTLY}await nextly.users[op]({});`)).toEqual([
      expect.stringContaining("chosen at run time"),
    ]);
  });

  it("is reported on a namespace given a name of its own, by every way it is taken out", () => {
    for (const source of [
      "const media = nextly.media;\nawait media.upload({ file });",
      "const { media } = nextly;\nawait media.upload({ file });",
      "const { media: files } = nextly;\nawait files.upload({ file });",
      'const { "media": files } = nextly;\nawait files.upload({ file });',
      "const media = nextly.media;\nconst again = media;\nawait again.upload({ file });",
      "const folders = nextly.media.folders;\nawait folders.create({ name });",
      "const { folders } = nextly.media;\nawait folders.create({ name });",
      "const media = nextly.media;\nconst { folders } = media;\nawait folders.create({ name });",
      "let media;\nmedia = nextly.media;\nawait media.upload({ file });",
    ]) {
      expect(edits(NEXTLY + source), source).toEqual([DIRECT_EDIT]);
    }
    // A name for a namespace the default does not judge is still left out,
    // where the method is no Direct API method.
    expect(
      found(
        `${NEXTLY}const jobs = nextly.jobs;\nawait jobs.queue({ slug: "x" });`
      )
    ).toEqual([]);
  });
});

describe("a plugin service call that may rely on the trusted default", () => {
  it("is reported with what to do", () => {
    expect(
      found(plugin("await ctx.services.collections.createEntry(slug, data);"))
    ).toEqual([
      {
        line: 3,
        column: 7,
        call: "ctx.services.collections.createEntry",
        edit: SERVICE_EDIT,
      },
    ]);
  });

  it("is reported on every service the default decides", () => {
    for (const call of [
      "ctx.services.media.findById(id, {});",
      "ctx.services.media.isInUse(id);",
      "ctx.services.media.readBytes(id, { maxBytes });",
      "ctx.services.media.listMedia();",
      "ctx.services.users.findById(id, { user });",
      "ctx.services.versions.list(ref);",
      "ctx.services.collections.updateEntry(slug, id, data, { context });",
    ]) {
      expect(edits(plugin(call)), call).toEqual([SERVICE_EDIT]);
    }
  });

  it("is not reported where its options already say who it is made as", () => {
    for (const call of [
      'ctx.services.collections.createEntry(slug, data, { as: "system" });',
      'ctx.services.collections.createEntry(slug, data, { as: "user", user });',
      'ctx.services.collections.createEntry(slug, data, { principal: { kind: "worker", id } });',
    ]) {
      expect(found(plugin(call)), call).toEqual([]);
    }
  });

  it("is reported where an access option may be undefined, or the options cannot be read", () => {
    for (const call of [
      "ctx.services.collections.createEntry(slug, data, { as: role });",
      "ctx.services.collections.createEntry(slug, data, opts);",
      "ctx.services.collections.createEntry(slug, data, { ...opts });",
      'ctx.services.collections.listEntries("posts", {}, { ["as"]: "system" });',
      'ctx.services.collections.createEntry(slug, data, { as: "system", ...opts });',
      "ctx.services.collections[op](slug, data);",
    ]) {
      expect(edits(plugin(call)), call).toEqual([
        expect.stringContaining('`as: "system"`'),
      ]);
    }
  });

  it("is reported on another API's `.services` too, in a file importing nothing from Nextly", () => {
    expect(
      edits(
        `import { client } from "./api-client";\nawait client.services.users.findById(id);`
      )
    ).toEqual([SERVICE_EDIT]);
  });
});

describe("every shape the earlier rewrite was found to misjudge", () => {
  // Each was a way a rewrite could give trust to a call that ran checked, or
  // miss a call that relied on it. None is followed now: each is reported.
  it.each([
    [
      "a second name for the instance",
      `${NEXTLY}const api = nextly;\nawait api.find({ collection: "a" });`,
    ],
    [
      "Nextly's instance imported under another name",
      `import { nextly as cms } from "nextly";\nawait cms.find({ collection: "a" });`,
    ],
    [
      "a getter's result held in a name",
      `import { getNextly } from "nextly";\nlet later;\nlater = await getNextly();\nawait later.find({ query });`,
    ],
    [
      "a getter imported under another name",
      `import { requireNextly as getCms } from "nextly/runtime";\nawait getCms().create({ data });`,
    ],
    [
      "a getter through a whole-module import",
      `import * as runtime from "nextly/runtime";\nawait runtime.requireNextly().find({ where });`,
    ],
    [
      "a request's instance taken out by destructuring",
      `const { nextly: api } = req;\nawait api.create({ data });`,
    ],
    [
      "a hook's request destructured in its parameter",
      `const hook = async ({ req: { nextly: cms } }) => cms.update({ id, data });`,
    ],
    [
      "a request's instance with a default",
      `const { nextly: api = fallback } = req;\nawait api.find({ where });`,
    ],
    ["an instance passed in", `await deps.nextly.find({ where });`],
    [
      "an instance passed in, under a name",
      `const { nextly: api } = deps;\nawait api.find({ where });`,
    ],
    [
      "a namespace taken off an instance passed in",
      `const { nextly: { users } } = deps;\nawait users.find({});`,
    ],
    [
      "a namespace taken off the instance",
      `${NEXTLY}const media = nextly.media;\nawait media.find({});`,
    ],
    [
      "a name shadowed, then copied",
      `import { nextly as api } from "nextly";\nfunction read(api) { const local = api; return local.find({ where }); }`,
    ],
    [
      "a private method's parameter named for the instance",
      `${NEXTLY}class Reader { #read(nextly) { return nextly.find({ where }); } }`,
    ],
    [
      "options with a comment before the first key",
      `${NEXTLY}await nextly.find({ /* All published\n  posts */ where });`,
    ],
    [
      "a loop variable named for the instance",
      `${NEXTLY}for (const nextly of clients) { await nextly.find({ where }); }`,
    ],
    [
      "a loop target given the instance",
      `${NEXTLY}let n;\nfor (n of [nextly]) { await n.find({ where }); }`,
    ],
    [
      "a parameter typed Nextly",
      `const read = (api: Nextly) => api.find({ where });`,
    ],
    [
      "the method chosen at run time",
      `${NEXTLY}await nextly[op]({ collection: "a" });`,
    ],
    [
      "a call on what an unknown function returns",
      `export {};\nawait (await instance()).findSingle({ slug: "s" });`,
    ],
    [
      "a namespace on what an unknown function returns",
      `await site().users.find({ limit: 1 });`,
    ],
    [
      "a value of the site's own module naming a collection",
      `import { cms } from "@/lib/cms";\nawait cms.find({ collection: "posts" });`,
    ],
    [
      "a namespace on a value of the site's own module",
      `import { cms } from "@/lib/cms";\nawait cms.users.find({ limit: 1 });`,
    ],
    [
      "another library's getter naming a collection",
      `import { getNextly } from "./sdk";\nconst api = await getNextly();\nawait api.find({ collection: "a" });`,
    ],
    [
      "requireNextly(config)'s instance",
      `import { requireNextly } from "nextly/runtime";\nawait requireNextly(config).users.find({ limit: 1 });`,
    ],
    [
      "a callback inside a hook",
      plugin("clients.map(client => client.services.users.findById(id));"),
    ],
    [
      "a callback parameter taking the hook's name",
      plugin("clients.map(ctx => ctx.services.users.findById(id));"),
    ],
    [
      "a second name for the container, shadowed",
      plugin(
        "const s = ctx.services;\nclients.map(s => s.users.findById(id));"
      ),
    ],
    [
      "a second name for the container, given another value",
      plugin(
        "let s = ctx.services;\ns = client.services;\ns.users.findById(id, {});"
      ),
    ],
    [
      "the context given another value",
      plugin("ctx = client;\nctx.services.users.findById(id, {});"),
    ],
    [
      "a name a hook saved the context under",
      `import { definePlugin } from "nextly";\nlet saved;\nexport default definePlugin({ init(captured) { saved = captured; } });\nexport const read = () => saved.services.media.findById(id, {});`,
    ],
    [
      "a second name for a service",
      plugin(
        "const media = ctx.services.media;\nconst files = media;\nawait files.findById(id, {});"
      ),
    ],
    [
      "a service taken out of the services",
      plugin("const { media } = ctx.services;\nawait media.findById(id);"),
    ],
    [
      "a service taken out with a default",
      plugin(
        "const { media = fallback } = ctx.services;\nawait media.findById(id);"
      ),
    ],
    [
      "the services taken out of the context",
      plugin(
        "const { services } = ctx;\nawait services.media.delete(id, undefined);"
      ),
    ],
    [
      "the history service under a name of its own",
      plugin(
        "const history = ctx.services.versions;\nawait history.list(ref);"
      ),
    ],
    [
      "the history service taken out of the services",
      plugin(
        "const { versions } = ctx.services;\nawait versions.getAutosave(ref, userId);"
      ),
    ],
    [
      "the services under a name of their own",
      plugin(
        "const { services: s } = ctx;\nawait s.collections.createEntry(slug, data);"
      ),
    ],
    [
      "a definePlugin that is not Nextly's",
      `import type { NextlyConfig } from "nextly";\nfunction definePlugin(def) { return def.init(client); }\ndefinePlugin({ init(ctx) { return ctx.services.users.findById(id, {}); } });`,
    ],
    [
      "definePlugin imported under another name",
      `import { definePlugin as make } from "nextly";\nexport default make({ init(ctx) { return ctx.services.users.findById(id, {}); } });`,
    ],
    [
      "a PluginContext that is not Nextly's",
      `import type { PluginContext } from "./my-types";\nexport const read = (ctx: PluginContext) => ctx.services.users.findById(id, {});`,
    ],
    [
      "a computed key naming a person",
      plugin(
        'ctx.services.collections.listEntries("posts", {}, { ["user"]: editor });'
      ),
    ],
    [
      "a computed key it cannot read",
      `${NEXTLY}await nextly.find({ collection: "a", [key]: value });`,
    ],
    [
      "the collection service handed on",
      `await deps.collections.updateEntry(slug, id, data);`,
    ],
  ])("reports %s", (_shape, source) => {
    // At least the call itself; `requireNextly(config)` is reported as well,
    // since defaults it cannot read may now throw.
    const calls = found(source);
    expect(calls.length, source).toBeGreaterThan(0);
    expect(
      calls.every(site => site.edit.length > 0),
      source
    ).toBe(true);
  });
});

describe("requireNextly asked for a default the shared instance refuses", () => {
  it("is reported, since it now throws", () => {
    for (const [options, says] of [
      ["{ overrideAccess: true }", "cannot be trusted as a whole"],
      ["{ user: admin }", "cannot act as one person"],
      ["{ actor: scope }", "cannot act as one person"],
      ["defaults", "could not"],
      ["{ ...defaults }", "could not"],
      // A quoted or computed key is not read, so the defaults are reported
      // as unread rather than passed as clean.
      ['{ "overrideAccess": true }', "could not"],
      ["{ ['user']: editor }", "could not"],
      ["{ [key]: value }", "could not"],
    ]) {
      const source = `import { requireNextly } from "nextly/runtime";\nexport const api = requireNextly(${options});`;
      expect(edits(source), options).toEqual([
        expect.stringContaining("INVALID_INPUT"),
      ]);
      expect(edits(source)[0], options).toContain(
        says === "could not" ? "`requireNextly(defaults)`" : says
      );
    }
    const checked = `import { requireNextly } from "nextly/runtime";\nexport const api = requireNextly({ overrideAccess: false });`;
    expect(found(checked)).toEqual([]);
  });
});

describe("an instance of one's own", () => {
  it("is reported where it does not say whether it is trusted", () => {
    for (const source of [
      `import { Nextly } from "nextly";\nconst api = new Nextly();`,
      `import { Nextly } from "nextly";\nconst api = new Nextly({ db });`,
      `import { Nextly } from "nextly";\nconst api = new Nextly(options);`,
      `import { Nextly as CMS } from "nextly";\nconst api = new CMS();`,
      `import * as N from "nextly";\nconst api = new N.Nextly({ secret });`,
    ]) {
      expect(edits(source), source).toEqual([CONSTRUCTION_EDIT]);
    }
  });

  it("is not reported where it says, or where its Nextly is another library's", () => {
    for (const source of [
      `import { Nextly } from "nextly";\nconst api = new Nextly({ overrideAccess: true });`,
      `import { Nextly } from "nextly";\nconst api = new Nextly({ db, overrideAccess: false });`,
      `import { Nextly } from "other-library";\nconst api = new Nextly();`,
    ]) {
      expect(found(source), source).toEqual([]);
    }
  });
});

describe("what is not a server call", () => {
  it("is left out", () => {
    for (const source of [
      `[1, 2].find(n => n > 1);`,
      `import _ from "lodash";\n_.find(items, match);`,
      `import { db } from "./db";\nawait db.find(query);`,
      `${NEXTLY}await nextly.jobs.queue({ slug: "x" });`,
      `${NEXTLY}await nextly.access.can({ user, action });`,
      `${NEXTLY}await nextly.forms.find({ slug: "contact" });`,
      plugin('await ctx.services.email.send({ to, subject: "Hi" });'),
      plugin("ctx.services.media.isImage(type);"),
    ]) {
      expect(found(source), source).toEqual([]);
    }
  });

  it("leaves out the namespaces the default does not judge", () => {
    expect(DIRECT_NAMESPACES.has("jobs")).toBe(false);
    expect(DIRECT_NAMESPACES.has("access")).toBe(false);
    expect(DIRECT_NAMESPACES.has("forms")).toBe(false);
  });
});

describe("a file", () => {
  it("that does not parse is said so", () => {
    const result = findCheckedServerCalls("export const = ;", "a.ts", parse);
    expect("unreadable" in result).toBe(true);
  });

  it("with JSX is read as JSX", () => {
    const source = `${NEXTLY}export const Page = async () => <div>{(await nextly.find({ collection: "a" })).items.length}</div>;`;
    expect(found(source, "app/page.tsx").map(site => site.call)).toEqual([
      "nextly.find",
    ]);
  });
});
