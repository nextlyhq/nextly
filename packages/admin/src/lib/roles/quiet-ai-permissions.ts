/**
 * The permissions the roles screen lists while AI is turned off.
 *
 * A plugin kept quiet for AI (one providing it, or one needing it) keeps its
 * permissions and every role keeps its grants of them, but nothing enforces
 * them until AI is on again. Listing them would offer switches that do
 * nothing, so they are left out while the server's AI status says AI is
 * turned off and names the plugin among those kept quiet. Only what is shown
 * changes: the role's stored grants, and what a save sends, stay as they are.
 *
 * Every permission is listed while the status is not known, when AI is on,
 * and when no AI package is installed: a permission is hidden only on the
 * server's word, never on a guess.
 *
 * @experimental With the AI contract.
 */
import type { AIStatus } from "nextly/ai-contract";

export function shownWhileAIQuiet<P extends { owner?: string | null }>(
  permissions: readonly P[],
  status: AIStatus | undefined
): P[] {
  if (status?.reason !== "turned-off") return [...permissions];
  const quiet = new Set(status.quietPlugins ?? []);
  return permissions.filter(
    permission => permission.owner == null || !quiet.has(permission.owner)
  );
}
