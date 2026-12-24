/**
 * The first line a built project command prints. Project work opens no database, so its first
 * line is its own output, printed once it has run (`first-line.ts`): the operation's own answer,
 * a dry run's opening line where it offers one, or, under `--json`, its document, which starts
 * with its result shape's name. Each is held to that, so a warning printed while it loads, or
 * another command's answer, is not taken for it.
 */
import type { OperationDefinition } from "../../operations/definition";
import { DRY_RUN_DONE } from "../dry-run";
import { ownLine, type FirstLine } from "../first-line";

import { documentSchemaOf } from "./document-schema";

/**
 * What each of core's project operations answers first, as its own `text` words it. An operation
 * not named here is held to its dry run's and its document's first line alone.
 */
const OWN_ANSWERS: Readonly<Record<string, RegExp>> = {
  // A listing's first section, a search's count, or one command's usage.
  "commands.list":
    /(Content|Core|Plugin \S+|\d+ commands? match|No command matches|nextly \S+)/,
  info: /Nextly +\S+/,
  // The script's own first line: zsh's must be `#compdef`, the others name their shell.
  completion:
    /(#compdef nextly|# nextly completion for (bash|fish|PowerShell))/,
  // The table's first column name (`--fields` may lead with any of them), the count when a page
  // holds none, or an empty list's sentence.
  "plugins.list":
    /((name|version|enabled|collections|routes|permissions)\b|\d+ (of \d+|shown)\.|No plugins registered\.)/,
  // The plugin's name, alone on the line, or the refusal of a name no plugin has.
  "plugins.info": /([@a-z0-9][\w@/.-]*$|✗ Plugin ".*" not found\.)/,
  // A plugin's line (short name · package · tier), what a search left out or found nothing of, or
  // the closing line when nothing else is said.
  "plugins.search":
    /(\S+ · \S+ · (Official|Labs|Community)\b|No Official or Labs plugin matches|\d+ plugins? that (doesn't|don't) fit|Plugins made by other people)/,
  // A saved site's name and address, or that none is saved.
  "sites.list": /(No site is saved in |\S+ {2,}\S+)/,
  // The removal, or the refusal of a name no saved site has (a dry run's too).
  "sites.remove": /(Removed ".*" |✗ This project saves no site as )/,
  "telemetry.status": /Telemetry is (on|off)\b/,
  "telemetry.enable": /Telemetry enabled\./,
  "telemetry.disable": /Telemetry disabled\./,
  "telemetry.reset": /Telemetry consent reset\./,
  // Said as its plan starts reading the project and the registry, before either answers.
  upgrade: /Starting the upgrade\.\.\./,
};

/** `text`, matched as it is written. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The first line the built command for the project operation `operation` prints. */
export function projectFirstLine(
  operation: Pick<OperationDefinition, "id" | "version" | "dryRun">
): FirstLine {
  const own = OWN_ANSWERS[operation.id];
  const forms = [
    ...(own === undefined ? [] : [own.source]),
    ...(operation.dryRun ? [literal(DRY_RUN_DONE)] : []),
    literal(`{"schema":${JSON.stringify(documentSchemaOf(operation))}`),
  ];
  return ownLine(new RegExp(`^(${forms.join("|")})`));
}
