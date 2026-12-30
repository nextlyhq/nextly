/**
 * How a development push names the index of a plugin no longer in the configuration that goes with
 * a column it removes (`removed-elements.ts` decides which): in each question it asks before anyone
 * consents, and in its output once it applies.
 *
 * @module domains/schema/pipeline/going-index-questions
 */
import { consoleLogger } from "../../../shared/types";
import {
  describeGoingWith,
  type GoingWithColumn,
} from "../ownership/going-indexes";
import {
  indexesGoingWithDrops,
  type PushElementOwners,
} from "../ownership/kept-elements";

import type { NextlySchemaSnapshot, Operation } from "./diff/types";
import type { RenameCandidate } from "./pushschema-pipeline-interfaces";
import type { ClassifierEvent } from "./resolution/types";

/**
 * Names, in the push's output, each index of a plugin no longer in the configuration that the
 * push takes with the columns it removes (`refuseRemovingOthersElements`).
 */
export function nameIndexesGoingWith(going: readonly GoingWithColumn[]): void {
  if (going.length === 0) return;
  consoleLogger.info(`[Nextly schema] The change ${describeGoingWith(going)}.`);
}

/**
 * The push's questions with each column drop naming the indexes of plugins no longer in the
 * configuration that go with it (`indexesGoingWithDrops`), so its data-loss question names them
 * before anyone consents. A rename candidate names them too: answered "drop and add", it drops the
 * column, and the index with it.
 */
export function namedGoingWith(
  questions: { candidates: RenameCandidate[]; events: ClassifierEvent[] },
  operations: readonly Operation[],
  owners: PushElementOwners | undefined,
  live: NextlySchemaSnapshot
): { candidates: RenameCandidate[]; events: ClassifierEvent[] } {
  if (owners === undefined) return questions;
  const going = indexesGoingWithDrops({
    operations,
    rows: owners.rows,
    declaring: owners.declaring,
    live,
  });
  if (going.length === 0) return questions;
  const on = (table: string, column: string): string | undefined => {
    const here = going.filter(
      index =>
        index.table.toLowerCase() === table.toLowerCase() &&
        index.columns.some(each => each.toLowerCase() === column.toLowerCase())
    );
    return here.length === 0 ? undefined : describeGoingWith(here);
  };
  return {
    candidates: questions.candidates.map(candidate => {
      const goesWith = on(candidate.tableName, candidate.fromColumn);
      return goesWith === undefined ? candidate : { ...candidate, goesWith };
    }),
    events: questions.events.map(event => {
      if (event.kind !== "destructive_drop") return event;
      const goesWith = on(event.tableName, event.columnName);
      return goesWith === undefined ? event : { ...event, goesWith };
    }),
  };
}
