/**
 * `nextly content list`, `nextly content get` and `nextly content describe`: one operation for each
 * kind of read, for every collection and Single, named in the input. A project's own commands
 * (`nextly posts list`) are made from these (`./views`).
 *
 * Each needs the read permission on what it names, decided at the run path's access step before
 * anything is read, and reads as the person. Each is marked for agents: the MCP adapter serves
 * them as the tools `find_entries`, `get_entry` and `describe_collection`. What they do is loaded
 * when one runs (`./read`, `./describe`); this module loads with the command line, so it imports
 * only what declaring them takes.
 *
 * @module operations/core/content
 * @experimental
 */
import { listText } from "../../../cli/render/list-text";
import {
  defineOperation,
  type OperationEffects,
  type OperationPermission,
} from "../../definition";

import {
  CONTENT_ITEM,
  CREATE_INPUT,
  DESCRIBE_INPUT,
  DESCRIBE_OUTPUT,
  GET_INPUT,
  LIST_INPUT,
  LIST_OUTPUT,
  SAVED_OUTPUT,
  UPDATE_INPUT,
} from "./input";
import { savedLines } from "./saved-changes";
import {
  descriptionLines,
  DRAFTS_WAITING_LINE,
  itemLines,
  listTable,
} from "./text";

/** Reads only. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** Reading needs the read permission on the collection or Single named. */
const READ_NAMED: OperationPermission = {
  kind: "entity",
  action: "read",
  reason:
    "Needs the read permission on the collection or Single it names, such as read-posts.",
};

const contentListOperation = defineOperation({
  id: "content.list",
  version: 1,
  command: ["content", "list"],
  aliases: [],
  summary: "List a collection's entries, newest first",
  description:
    "Lists the entries of one collection you may read, newest first, 20 a page: published ones unless status asks for draft or all. Filters with where (the REST API's JSON filter), orders with sort, answers in one language with locale, and returns only the fields named in fields. Links to other entries are their IDs. Pages with limit (at most 100) and after, and states the total; go on while there is a next cursor, since a page can hold fewer entries than its limit, or none, before the list ends; all follows the pages to at most 1,000 entries. A page over 64 KB ends early, after a whole entry, and says so. An entry added or removed between two pages moves those after it by one. An entry whose waiting draft you could read is listed without the draft's changes, marked _draft: waiting, and without a revision (_rev). Each entry with a draft waiting is read once more, so where many have one, a page at a time answers sooner than all. Reads only, as you: needs the read permission on the collection. Call content.get with an entry's id for one entry.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  // Its answer is what people wrote, so a coding tool asks before it runs this.
  showsSiteData: true,
  effects: READS,
  doors: ["local", "site", "chat"],
  chatExposed: true,
  permission: READ_NAMED,
  dryRun: false,
  long: false,
  content: "read",
  examples: [
    { summary: "The newest posts", input: { collection: "posts" } },
    {
      summary: "Posts whose title says menu, by title",
      input: {
        collection: "posts",
        where: '{"title":{"contains":"menu"}}',
        sort: "title",
      },
    },
    {
      summary: "The titles of the drafts",
      input: { collection: "posts", status: "draft", fields: ["id", "title"] },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  toolName: "find_entries",
  run: async (context, input) => {
    const { listContent } = await import("./read");
    return listContent(context, input);
  },
  text: (result, style) =>
    result.items.length === 0 && result.meta.next === null
      ? ["No entries."]
      : [
          ...listText({
            ...listTable(result.items, style.again),
            page: result.meta,
            command: style.again,
            color: style.color,
          }),
          ...(result._note === undefined ? [] : [DRAFTS_WAITING_LINE]),
        ],
});

const contentGetOperation = defineOperation({
  id: "content.get",
  version: 1,
  command: ["content", "get"],
  // An entry's ID is the word after the command; a Single is read without one.
  positional: ["id"],
  aliases: [],
  summary: "Show one entry of a collection, or a Single",
  description:
    "Reads one entry of a collection by its id, or a Single by its name: published unless status asks for draft or all, or the draft that waits to be published with draft. Where there is a draft you could read and didn't ask for, _draft says waiting and no revision (_rev) is given: the next change builds on the draft, so read that first. Answers in one language with locale, returns only the fields named in fields, and gives rich text as Markdown with richText. Links to other entries are their IDs. An entry that doesn't exist and one you may not read are answered alike. Reads only, as you: needs the read permission on the collection or Single, and never creates a Single that has no content yet. Call content.list to find an id.",
  input: GET_INPUT,
  output: CONTENT_ITEM,
  level: "read",
  // Its answer is what people wrote, so a coding tool asks before it runs this.
  showsSiteData: true,
  effects: READS,
  doors: ["local", "site", "chat"],
  chatExposed: true,
  permission: READ_NAMED,
  dryRun: false,
  long: false,
  content: "read",
  examples: [
    {
      summary: "One post",
      input: {
        collection: "posts",
        id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20",
      },
    },
    { summary: "A Single", input: { single: "site-settings" } },
    {
      summary: "The draft of a Single, with the changes not published yet",
      input: { single: "site-settings", draft: true },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  toolName: "get_entry",
  run: async (context, input) => {
    const { getContent } = await import("./read");
    return getContent(context, input);
  },
  text: item => itemLines(item),
});

const contentDescribeOperation = defineOperation({
  id: "content.describe",
  version: 1,
  command: ["content", "describe"],
  // One field's path is the word after the command; without one, every field is shown.
  positional: ["field"],
  aliases: [],
  summary: "Show a collection's or a Single's fields, and what each takes",
  description:
    "Says what a collection or a Single is made of: each field's name, type and label, whether it is required, holds a list, is translated or is rich text, its choices, what it links to, and, for a collection, whether content.list can filter and sort by it; also whether entries are drafts until they are published, and the languages. What is inside a group, a repeater or a field group is named, and shown by giving the field's path in field. Shows only fields you may read on every entry: hidden fields and passwords never, and that some may be missing is said in every answer. Reads only, as you: needs the read permission on the collection or Single. Shows no entry; call content.list for those.",
  input: DESCRIBE_INPUT,
  output: DESCRIBE_OUTPUT,
  level: "read",
  // The fields a site made in its admin are part of what it holds.
  showsSiteData: true,
  effects: READS,
  doors: ["local", "site", "chat"],
  chatExposed: true,
  permission: READ_NAMED,
  dryRun: false,
  long: false,
  examples: [
    { summary: "The fields of posts", input: { collection: "posts" } },
    {
      summary: "What is inside one of them",
      input: { collection: "posts", field: "seo" },
    },
    { summary: "A Single's fields", input: { single: "site-settings" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  toolName: "describe_collection",
  run: async (context, input) => {
    const { describeContent } = await import("./describe");
    return describeContent(context, input);
  },
  text: result => descriptionLines(result),
});

/**
 * Saves drafts: nothing that visitors see is changed or removed. A stored save sends the entry's
 * event, which webhooks subscribed to it receive.
 */
const SAVES_DRAFTS: OperationEffects = {
  destroys: false,
  idempotent: false,
  outside: true,
  spendsAi: false,
};

/**
 * A change can write over a text that couldn't be had back, and only where the run asks for it
 * (`replaceForGood`): the plan of each run says whether it does (`removesForGood`), as a delete's
 * says whether the trash keeps what it removes.
 */
const CHANGES_DRAFTS: OperationEffects = { ...SAVES_DRAFTS, destroys: true };

/** What both descriptions say is not held back. */
const NOT_HELD =
  "A separate save that one of the site's own hooks makes, and a release that is already planned, are not held back by this.";

const contentCreateOperation = defineOperation({
  id: "content.create",
  version: 1,
  command: ["content", "create"],
  aliases: [],
  summary: "Create an entry of a collection, as a draft",
  description: `Creates one entry of a collection as a draft: visitors don't see it until a person publishes it, which this never does, or a release that is planned already does. fields takes the values by name, rich text as Markdown and links as IDs; call content.describe for the fields and what each takes. Everything wrong with them is told at once, each with its path and what is needed there, and nothing is saved then. Refused where entries can't be drafts. The answer has the id, the _rev to change it from, and the required fields still without a value. The id is what tells that it was made: after a lost answer, look for it with content.list and status draft before creating again. As you: needs the create permission on the collection. ${NOT_HELD}`,
  input: CREATE_INPUT,
  output: SAVED_OUTPUT,
  level: "draft",
  effects: SAVES_DRAFTS,
  doors: ["local", "site", "chat"],
  // Marked for agents. The adapter keeps its tool from outside apps (`notOn`) until a person decides.
  chatExposed: true,
  permission: {
    kind: "entity",
    action: "create",
    reason:
      "Needs the create permission on the collection it names, such as create-posts.",
  },
  dryRun: true,
  long: false,
  content: "write",
  savesDraftsOnly: true,
  examples: [
    {
      summary: "A new post, its body in Markdown",
      input: {
        collection: "posts",
        fields: { title: "Spring menu", body: "## Starters\n\nPea soup." },
      },
    },
  ],
  exitCodes: [
    { code: 2, meaning: "the entry would be live at once, or you may not" },
  ],
  source: { kind: "core" },
  stability: "experimental",
  toolName: "create_draft",
  plan: async (context, input) => {
    const { planSave } = await import("./write");
    return planSave(context, input);
  },
  run: async (context, input) => {
    const { saveContent } = await import("./write");
    return saveContent(context, input);
  },
  text: result => savedLines(result),
});

const contentUpdateOperation = defineOperation({
  id: "content.update",
  version: 1,
  command: ["content", "update"],
  // An entry's ID is the word after the command; a Single is changed without one.
  positional: ["id"],
  aliases: [],
  summary: "Change an entry of a collection, or a Single, as a draft",
  description: `Changes one entry of a collection by its id, or a Single by its name, as a draft: what is published stays as it is until a person publishes the change, which this never does, or a release that is planned already does; the answer's goesLiveAt says when. Read it with content.get and draft first, and give its _rev as rev. fields takes only what changes: a group as its changed parts, a list as all its rows, one it has as its id and the changed parts; removeRows names the rows to remove. Rich text is Markdown; richText changes one by its path in parts (edits, each found exactly once) or whole, and names blocks to take out in removeBlocks. What a change doesn't touch stays as it is stored, and formatting a rewritten text lost is told. Everything wrong is told at once, each with its path and what is needed there, and nothing is saved then. A change that would leave nothing or little of a text that couldn't be had back is refused unless replaceForGood is given, which counts as removing data for good. Refused where the entry changed since rev, where somebody has it open in the admin, and where the change would be live. As you: needs the update permission on the collection or Single. ${NOT_HELD}`,
  input: UPDATE_INPUT,
  output: SAVED_OUTPUT,
  level: "draft",
  effects: CHANGES_DRAFTS,
  doors: ["local", "site", "chat"],
  // Marked for agents. The adapter keeps its tool from outside apps (`notOn`) until a person decides.
  chatExposed: true,
  permission: {
    kind: "entity",
    action: "update",
    reason:
      "Needs the update permission on the collection or Single it names, such as update-posts.",
  },
  dryRun: true,
  long: false,
  content: "write",
  savesDraftsOnly: true,
  examples: [
    {
      summary: "A new title",
      input: {
        collection: "posts",
        id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20",
        rev: "7.en:3",
        fields: { title: "Summer menu" },
      },
    },
    {
      summary: "One word of a rich text",
      input: {
        collection: "posts",
        id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20",
        rev: "7.en:3",
        richText: {
          body: { edits: [{ find: "Munday", replace: "Monday" }] },
        },
      },
    },
    {
      summary: "A Single",
      input: {
        single: "site-settings",
        rev: "4",
        fields: { tagline: "Open all summer" },
      },
    },
  ],
  exitCodes: [
    {
      code: 2,
      meaning:
        "the revision is missing or out of date, somebody is editing the entry, or the change would go live",
    },
  ],
  source: { kind: "core" },
  stability: "experimental",
  toolName: "update_draft",
  plan: async (context, input) => {
    const { planSave } = await import("./write");
    return planSave(context, input);
  },
  run: async (context, input) => {
    const { saveContent } = await import("./write");
    return saveContent(context, input);
  },
  text: result => savedLines(result),
});

export const CONTENT_OPERATIONS = [
  contentListOperation,
  contentGetOperation,
  contentDescribeOperation,
  contentCreateOperation,
  contentUpdateOperation,
];
