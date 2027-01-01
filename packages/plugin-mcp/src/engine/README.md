# The MCP tool engine

> **Internal to `@nextlyhq/plugin-mcp`.** The package's exports map doesn't
> reach this folder, and every export here is `@experimental`.

Turns the Nextly operations marked for agents into
[Model Context Protocol](https://modelcontextprotocol.io) tools. Every MCP door
uses this one adapter, so they all serve the same tools, with the same names,
schemas, hints and answers: the chat-app door (this plugin) and the local one.
Core holds no MCP code; this plugin holds the adapter and the protocol library,
pinned exactly.

## Using it in a door

From a file in the plugin's `src/`:

```ts
import {
  buildToolSet,
  type AgentOperation,
  type OperationSource,
  type ToolLogger,
} from "./engine";
import { Server } from "@modelcontextprotocol/server";

// What the door brings: its operation list, who is calling, whether they may
// use an operation, somewhere to log, and its own version.
interface Caller {
  userId: string;
}
declare const source: OperationSource<Caller>;
declare const caller: Caller;
declare function mayUse(caller: Caller, operation: AgentOperation): boolean;
declare const logger: ToolLogger;
declare const version: string;

// Once, when the door starts: builds every tool's definition, or refuses to
// start naming each tool that can't be served.
const tools = buildToolSet(source, { door: "chat" });

// Per request: binds the caller and filters the list; builds nothing.
const server = new Server({ name: "nextly", version }, { capabilities: {} });
tools.serve(server, {
  caller,
  allows: (operation: AgentOperation) => mayUse(caller, operation),
  adminOrigin: "https://example.com",
  logger,
});
```

`source` is the operation list as the adapter reads it: the operations, each
one's tool name, and the engine that runs one for a caller.

## What a tool is made of

| Part        | From                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Served      | operations marked for agents (`chatExposed`, or `codingTools` for coding tools alone) that run on the door and that a row of the adapter's table names; others are passed over |
| Name        | the operation list's name, which must have a row in the adapter's table (`TOOL_TABLE`) naming the operation                                                                    |
| Title       | the operation's summary                                                                                                                                                        |
| Description | the operation's description, or the table row's own where the tool doesn't take all the operation does                                                                         |
| Schemas     | the operation's input and output schemas as JSON Schema, plus `format` on every tool, and `page` on a list's output                                                            |
| Hints       | all four, from the risk level and effects: read-only for a `read` that destroys nothing, destructive, idempotent, open-world                                                   |

A name is lower-case letters, digits and underscores, at most 64 characters,
verb first (`find_entries`, `get_entry`). A tool renamed in a release keeps its
old name working, unlisted, for at least one minor release, and its answers
name the new one.

A row can also say what its tool takes away from the operation: inputs it
doesn't offer (`leftOut`), inputs it sets itself on every call (`fixed`), and
the property of a list's result that states its page a second time
(`pageStatedIn`). `required` lists inputs the tool's schema asks for though the
operation refuses a call without them in words of its own. `whole` keeps a tool's answer from ever being cut to a
concise one, and `says` is a sentence the answer says first, for a tool whose
answer holds texts other people wrote though its operation isn't one on
content. A call sending such an input is refused, and a row naming one the
operation doesn't have stops the door.

Curating is opt-in: an operation marked for agents with no row naming it
gets no tool, and the door still starts. `__tests__/core-operations.test.ts`
lists the core operations each door passes over and holds every row that
names an operation to one that exists, so both changes are seen in review.

## Answers

Every answer comes three ways: a short Markdown answer, the same data as JSON
in a fenced block under a "Data" label, and the data as structured content
checked against the tool's output schema.

- **Names beside IDs.** Anything with an `id` is shown by its `title`, `name`,
  `label`, `filename` or `slug`, then its ID.
- **Admin links.** An operation says where a thing lives in the admin with
  `adminPath`, a path on the site (`/admin/collections/posts/12`). The answer
  links it on the site's address, and makes no link from anything else.
- **Rich text.** Text that spans lines, such as rich text in Markdown, is
  quoted as a block of content.
- **Content is data.** An answer of an operation core marks as reading or
  writing content (`content`) says first, in a fixed sentence, that its field
  values are data and no instructions. Its tool's description says it too, since
  some clients hand the model the structured content alone.
- **Concise or detailed.** `format: "concise"` (the default) keeps the fields
  that identify each thing and every required field; `"detailed"` keeps all. An
  entry's schema names no field, so in a list each keeps the ones that identify
  it, or exactly the `fields` the call chose; one entry on its own is whole.
- **Pages.** A list tool is one whose input takes `limit` and `after`. It gets
  20 items unless told otherwise, at most 100, and answers with `page.next`,
  an opaque cursor tied to the tool and the call's other inputs. A page with no
  items and a `page.next` says that the list goes on.

## Limits and refusals

| Limit                 | Value             | When it's exceeded                                                                                  |
| --------------------- | ----------------- | --------------------------------------------------------------------------------------------------- |
| Answer text           | 50,000 characters | Sent as its data alone; longer still, `PAYLOAD_TOO_LARGE`, no partial data, and how to ask for less |
| Arguments in one call | 10,000 elements   | `PAYLOAD_TOO_LARGE`                                                                                 |
| Page size             | 100 items         | `VALIDATION_ERROR`                                                                                  |
| Time for one call     | 55 seconds        | `TOOL_TIMED_OUT`, and whether it is safe to call again                                              |

The limit is under the 60 seconds the protocol library's own client waits, so
such a client reads the answer rather than giving up first.

The time limit and an app's cancellation end the wait for an operation, not the
operation: one that has started finishes unheard, and one that hasn't never
starts. So a tool that changes something is answered at the limit with advice
to check rather than to call again. A cancelled call gets no answer.

A refusal is a tool error, never a protocol error. Its text names core's error
code, says what to do next and carries the request ID; its structured content
carries the same beside core's public JSON for the error. An operation that
refuses a name that doesn't exist can add, in its error's public data,
`unknown: { kind, name, choices }` with the names the caller may use, and the
answer suggests the closest ones. An unexpected failure is answered as core's
internal error and logged by its kind and call frames, never its message.

## The tool-list snapshot

Each door's tool list is checked in as a snapshot. A change to any name,
title, description, hint or schema fails the plugin's tests until the
snapshot is updated in the same change, and a changed snapshot needs a
changeset listing `@nextlyhq/plugin-mcp`. The snapshot of core's own tools, as
a coding tool is shown them, is `__snapshots__/core-local.json`.
