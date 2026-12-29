/**
 * A plugin's connections, as the SDK types them: `contributes.connections`
 * and `PluginConnectionSource`.
 *
 * What these pin: every ask comes with the plugin's context first and says
 * whose connections it is about; `end` is given ids and who ends them, never
 * whether they may; and an answer without whose a row is does not compile.
 * Each is an assertion the checker evaluates.
 */
import { expectTypeOf } from "vitest";

import {
  definePlugin,
  type ConnectionRow,
  type PluginConnectionSource,
  type PluginContext,
  type StandingConnection,
} from "@nextlyhq/plugin-sdk";

declare const source: PluginConnectionSource;
definePlugin({
  name: "@acme/apps",
  version: "1.0.0",
  nextly: "*",
  contributes: { connections: [source] },
});

type Ask<K extends "list" | "standing" | "end"> = Parameters<
  PluginConnectionSource[K]
>;
/** An ask by its fields, however its type is put together. */
type Fields<T> = { [K in keyof T]: T[K] };
expectTypeOf<Ask<"list">[0]>().toEqualTypeOf<PluginContext>();
expectTypeOf<Fields<Ask<"list">[1]>>().toEqualTypeOf<{
  person: string | null;
  page: number;
  limit: number;
  signal: AbortSignal;
}>();
expectTypeOf<Fields<Ask<"end">[1]>>().toEqualTypeOf<{
  ids: readonly string[];
  by: { userId: string };
  signal: AbortSignal;
}>();

expectTypeOf<StandingConnection>().toEqualTypeOf<{
  id: string;
  person: string;
  kind: string;
}>();
expectTypeOf<Omit<ConnectionRow, "person">>().not.toExtend<ConnectionRow>();
