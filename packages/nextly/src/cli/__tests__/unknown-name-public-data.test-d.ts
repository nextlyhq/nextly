/**
 * The public data a refusal of an unknown name carries, which the CLI's typo
 * suggestions and the agent doors both read. The checker evaluates each
 * assertion: a kind list widened to any text, or the member dropped from the
 * union every error's public data is typed by, fails by name.
 */
import { expectTypeOf } from "vitest";

import type {
  PublicData,
  UnknownNamePublicData,
} from "../../errors/public-data";

// The kinds a reader can word: a closed list, not any text.
expectTypeOf<UnknownNamePublicData["unknown"]["kind"]>().toEqualTypeOf<
  "field" | "collection" | "single" | "block"
>();

// The name as given, and the names offered instead.
expectTypeOf<
  UnknownNamePublicData["unknown"]["name"]
>().toEqualTypeOf<string>();
expectTypeOf<UnknownNamePublicData["unknown"]["choices"]>().toEqualTypeOf<
  string[]
>();

// An error may carry it as its public data.
expectTypeOf<UnknownNamePublicData>().toExtend<PublicData>();
