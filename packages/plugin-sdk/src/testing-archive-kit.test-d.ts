/**
 * Type-level test of the archive test kit as `@nextlyhq/plugin-sdk/testing`
 * re-exports it: a plugin package's test hands it the site it booted, and
 * gets back the calls an archive makes. Checked by `tsc --noEmit`
 * (check-types).
 *
 * @experimental The kit is experimental with the archive hook it tests; this
 *   pins its shape as it stands.
 */
import { expectTypeOf } from "vitest";

import {
  archiveTestKit,
  findSeededSecrets,
  type ArchivePart,
  type ArchiveTestExport,
  type ArchiveTestKit,
  type OutgoingProfile,
  type OutputPart,
  type SeededSecret,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";

// Handed the booted site, it answers the kit.
expectTypeOf(archiveTestKit).parameters.toEqualTypeOf<[TestNextly]>();
expectTypeOf(archiveTestKit).returns.toEqualTypeOf<ArchiveTestKit>();

// An export is asked for by profile, and answers parts and warnings.
expectTypeOf<ArchiveTestKit["export"]>()
  .parameter(0)
  .toEqualTypeOf<OutgoingProfile>();
expectTypeOf<
  Awaited<ReturnType<ArchiveTestKit["export"]>>
>().toEqualTypeOf<ArchiveTestExport>();
expectTypeOf<ArchivePart["kind"]>().toEqualTypeOf<
  "table" | "collection" | "single" | "settings"
>();

// The scan takes the parts as text and the seeds it looks for.
expectTypeOf(findSeededSecrets)
  .parameter(0)
  .toEqualTypeOf<Iterable<OutputPart>>();
expectTypeOf(findSeededSecrets)
  .parameter(1)
  .toEqualTypeOf<readonly SeededSecret[]>();
