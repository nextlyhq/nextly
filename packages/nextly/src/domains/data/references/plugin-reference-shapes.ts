/**
 * The seam a field type a plugin adds uses to say which references its
 * stored value holds.
 *
 * Core cannot know what a plugin's value means, so the plugin declares one
 * visit over it: called with the value and a function to hand each reference
 * it holds to, it returns the value with each reference replaced by what that
 * function answered. The same visit lists references (every answer keeps the
 * reference) and rewrites them (an answer gives the new id or address), so
 * the two cannot disagree. A plugin field type that declares no shape is read
 * as JSON, for the media addresses under `src` or `url`.
 *
 * The plugin SDK's archive declaration fills this map; core holds no plugin
 * logic of its own here.
 *
 * @module domains/data/references/plugin-reference-shapes
 */

import type { PluginContext } from "../../../plugins/plugin-context";

/** A reference a plugin field type's value holds. */
export type PluginFieldReference =
  /** An entry's or media item's id, in the collection named. */
  | { collection: string; id: string }
  /** A media file's address. */
  | { url: string };

/**
 * What a plugin field type declares: a visit over its stored value, already
 * parsed from JSON when the dialect returned a string. `at` answers the id or
 * address to store in place of each reference, or `undefined` to keep it. A
 * visit that changes nothing returns the value it was given.
 *
 * A value may hold references its own text cannot tell apart (an image chosen
 * through a component's settings, where only the component's definition says
 * which setting is an image). Such a shape declares `prepare`: core calls it
 * once per run, before any value is visited, with the plugin's context, and
 * hands what it answers to every visit of that run as `lookups`. A shape
 * without `prepare` is visited with `lookups` undefined.
 */
export interface PluginReferenceShape<TLookups = unknown> {
  prepare?(ctx: PluginContext): Promise<TLookups>;
  visit(
    value: unknown,
    at: (reference: PluginFieldReference) => string | undefined,
    lookups: TLookups
  ): unknown;
}

/**
 * A shape ready for the walker: its lookups, if it has any, already read for
 * this run. The walker only ever visits, so a shape whose `prepare` was never
 * called cannot reach it.
 */
export interface PreparedReferenceShape {
  visit(
    value: unknown,
    at: (reference: PluginFieldReference) => string | undefined
  ): unknown;
}

/** The prepared shapes, by the field type a plugin adds. */
export type PluginReferenceShapes = ReadonlyMap<string, PreparedReferenceShape>;

/**
 * A declared shape made ready for one run: `prepare`, when it has one, is
 * called here and only here, once, and its answer handed to every visit.
 * `contextOf` is asked for the plugin's context only when there is a
 * `prepare` to call.
 */
export async function prepareReferenceShape(
  shape: PluginReferenceShape,
  contextOf: () => PluginContext
): Promise<PreparedReferenceShape> {
  const lookups =
    shape.prepare === undefined ? undefined : await shape.prepare(contextOf());
  return { visit: (value, at) => shape.visit(value, at, lookups) };
}
