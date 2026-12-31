/**
 * How the blocks of the site are written: what each takes in its settings and its slots, with an
 * example. Read from the blocks' own declarations, as the editor reads them, less what only an
 * editor draws with.
 *
 * @module page-tools/describe-blocks
 */
import {
  blockLabelFrom,
  type AnyBlockDefinition,
  type PropSchema,
} from "@nextlyhq/blocks-engine";
import { propLabel } from "@nextlyhq/builder/ops";

import type { Definition } from "../plugin-definition/state";

import type {
  DescribeBlocksInput,
  DescribeBlocksOutput,
  DescribedBlock,
} from "./reading-shapes";

/** What a declaration says of a setting that only places it in the editor. */
const FOR_THE_EDITOR: ReadonlySet<string> = new Set([
  "code",
  "group",
  "inline",
  "placeholder",
  "section",
  "actionLabel",
]);

/** The most characters of descriptions one answer holds; the first block is always given. */
const ROOM = 40_000;

/** `value` as JSON holds it: a function in a declaration is code, and not something to send. */
function asJson(value: unknown): unknown {
  const text = JSON.stringify(value);
  return text === undefined ? undefined : (JSON.parse(text) as unknown);
}

function settingOf(
  name: string,
  schema: PropSchema,
  defaults: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const told = Object.fromEntries(
    Object.entries(schema).filter(([key]) => !FOR_THE_EDITOR.has(key))
  );
  const usual = asJson(defaults[name]);
  return {
    ...(asJson(told) as Record<string, unknown>),
    label: propLabel(name, schema),
    ...(usual === undefined ? {} : { default: usual }),
  };
}

function describedBlock(block: AnyBlockDefinition): DescribedBlock {
  const defaults = (block.defaultProps ?? {}) as Record<string, unknown>;
  const settings = Object.entries(block.props ?? {}).flatMap(
    ([name, schema]) =>
      schema === undefined
        ? []
        : [[name, settingOf(name, schema, defaults)] as const]
  );
  return {
    name: block.name,
    label: blockLabelFrom(block.name, block),
    description: block.description,
    version: block.version,
    settings: Object.fromEntries(settings),
    slots: asJson(block.slots ?? {}) as Record<string, unknown>,
    ...(block.parent === undefined ? {} : { onlyIn: [...block.parent] }),
    ...(block.supports === undefined
      ? {}
      : { supports: asJson(block.supports) as Record<string, unknown> }),
    example: (asJson(block.example.props) ?? {}) as Record<string, unknown>,
  };
}

/** How each of the blocks named is written, as many as one answer holds. */
export function describeBlocks(
  def: Definition,
  { names }: DescribeBlocksInput
): DescribeBlocksOutput {
  const blocks: DescribedBlock[] = [];
  const unknown: string[] = [];
  const leftOut: string[] = [];
  let room = ROOM;
  for (const name of new Set(names)) {
    const block = def.blocks.get(name);
    if (block === undefined) {
      unknown.push(name);
      continue;
    }
    const described = describedBlock(block);
    room -= JSON.stringify(described).length;
    if (room < 0 && blocks.length > 0) leftOut.push(name);
    else blocks.push(described);
  }
  return { blocks, unknown, leftOut };
}
