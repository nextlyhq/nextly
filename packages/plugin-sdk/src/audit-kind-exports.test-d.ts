/**
 * The kinds a plugin declares in `contributes.audit`, as the SDK types them.
 *
 * What these pin: a kind gives its Type and its label together or not at
 * all, so a kind with a Type and no label (or the reverse) does not compile;
 * the Type is one of the six and nothing else; and a kind declared the older
 * way, with neither, still compiles. Each is an assertion the checker
 * evaluates, so a declaration that made both fields optional, or widened the
 * Type to a string, fails here rather than at a plugin author's start.
 */
import { expectTypeOf } from "vitest";

import type {
  PluginAuditDeclaration,
  PluginAuditFilterColumn,
  PluginAuditFilterDeclaration,
  PluginAuditKindDeclaration,
  PluginAuditKindType,
} from "@nextlyhq/plugin-sdk";

// The six Types, exactly.
expectTypeOf<PluginAuditKindType>().toEqualTypeOf<
  "content" | "settings" | "people" | "security" | "agents" | "data"
>();

// The element `contributes.audit.kinds` takes is the SDK's named one.
expectTypeOf<
  PluginAuditDeclaration["kinds"][number]
>().toEqualTypeOf<PluginAuditKindDeclaration>();

// A kind with its Type and label, and one declared the older way.
expectTypeOf<{
  kind: string;
  metadataKeys: string[];
  type: "data";
  label: string;
}>().toExtend<PluginAuditKindDeclaration>();
expectTypeOf<{
  kind: string;
  metadataKeys: string[];
}>().toExtend<PluginAuditKindDeclaration>();

// A Type without a label, a label without a Type, and a Type that is not one
// of the six are each refused.
expectTypeOf<{
  kind: string;
  type: "data";
}>().not.toExtend<PluginAuditKindDeclaration>();
expectTypeOf<{
  kind: string;
  label: string;
}>().not.toExtend<PluginAuditKindDeclaration>();
expectTypeOf<{
  kind: string;
  type: "telepathy";
  label: string;
}>().not.toExtend<PluginAuditKindDeclaration>();

// A whole declaration mixing both ways compiles; the rule that a plugin gives
// every kind a Type once it gives one is checked when the app starts.
expectTypeOf<{
  kinds: [
    { kind: string; type: "security"; label: string },
    { kind: string; metadataKeys: string[] },
  ];
}>().toExtend<PluginAuditDeclaration>();

// A filter matches one of the four columns that record who stood behind a
// row, and no other.
expectTypeOf<PluginAuditFilterColumn>().toEqualTypeOf<
  "agentName" | "credentialId" | "door" | "agentSessionId"
>();
expectTypeOf<{
  name: string;
  label: string;
  column: "credentialId";
}>().toExtend<PluginAuditFilterDeclaration>();
expectTypeOf<{
  name: string;
  label: string;
  column: "userId";
}>().not.toExtend<PluginAuditFilterDeclaration>();
// A declaration's filters are optional beside its kinds.
expectTypeOf<{
  kinds: [];
}>().toExtend<PluginAuditDeclaration>();
