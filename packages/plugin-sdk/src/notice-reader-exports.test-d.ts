/**
 * `noticeReaderFor`, as the SDK publishes it: asked with a user id, it answers
 * a route identity to read as, or `null`.
 *
 * What these pin: the parameter is the id a notice kind's `readable` and
 * `visible` hooks are handed, and the answer is the same identity a route's
 * caller resolves to, so a plugin reads for a person in a notice exactly as it
 * reads for them in a route; and `null` is part of the answer, so a plugin
 * must handle an account that is gone. Each is an assertion the checker
 * evaluates.
 */
import { expectTypeOf } from "vitest";

import {
  noticeReaderFor,
  type PluginRouteIdentity,
} from "@nextlyhq/plugin-sdk";

expectTypeOf(noticeReaderFor).parameter(0).toEqualTypeOf<string>();
expectTypeOf(noticeReaderFor).returns.toEqualTypeOf<
  Promise<PluginRouteIdentity | null>
>();
// Null is part of the answer: a plugin can't treat it as always present.
expectTypeOf<null>().toExtend<Awaited<ReturnType<typeof noticeReaderFor>>>();
