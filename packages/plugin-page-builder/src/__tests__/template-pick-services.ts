/**
 * Pick services for a unit test that never picks: every read answers no
 * rows, every write is refused, so a test that reaches one by mistake fails
 * rather than passing on a stub. Shared by the template route and guard
 * tests, which build a whole `TemplateGuardSetup`.
 *
 * @module __tests__/template-pick-services
 */
import type { PickServices } from "../templates/template-picks";

/** Services over an empty picks collection that refuse every write. */
export function noPickServices<Tx>(): PickServices<Tx> {
  const refused = (): Promise<never> =>
    Promise.reject(new Error("this test makes no pick"));
  return {
    picks: "template-picks",
    templates: "templates",
    listForUpdate: async () => ({ data: [] }),
    list: async () => ({ data: [] }),
    create: refused,
    update: refused,
    delete: refused,
    hold: async () => true,
  };
}
