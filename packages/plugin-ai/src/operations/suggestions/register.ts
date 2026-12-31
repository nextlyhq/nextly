import type { FolderRegister } from "../../plugin-builder";

import { suggestionOperations } from "./operations";

/** What waits for a person beside an entry, and their decision on it, as operations. */
export const registerSuggestionOperations: FolderRegister = (
  builder,
  runtime
) => {
  builder.contribute({ operations: suggestionOperations(runtime) });
};
