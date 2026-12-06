/**
 * The receiver's whole suite again, every post taken by the page itself
 * (`takeFormEntries`) rather than by the receiver's own address: the same
 * checks in the same order, answered the same way. Each post's body is
 * parsed first, as the page's framework parses it, and the outcome answered
 * as the receiver answers it (`answerTakenPost`), so every assertion on
 * where the visitor goes holds for both entries.
 *
 * A form with a file field is never posted to the page (its post names its
 * form in the receiver's address, read before its body), so the tests of
 * that post stay with the receiver's own address.
 */
import { vi } from "vitest";

vi.mock("./receiver", async original => {
  const receiver = await original<typeof import("./receiver")>();
  return {
    ...receiver,
    receiveFormPost: async (
      request: Request,
      deps: import("./receiver").ReceiverDeps
    ): Promise<Response> => {
      // A file form's post, naming its form in the address: never the page's.
      if (new URL(request.url).searchParams.has("_form")) {
        return receiver.receiveFormPost(request, deps);
      }
      let entries: [string, string | File][];
      try {
        entries = [...(await request.clone().formData()).entries()];
      } catch {
        // A body no framework parses as a form: the receiver's own refusal.
        return receiver.receiveFormPost(request, deps);
      }
      const taken = await receiver.takeFormEntries(entries, request, deps);
      return taken.kind === "refused"
        ? new Response(taken.message, { status: taken.status })
        : receiver.answerTakenPost(taken);
    },
  };
});

await import("./receiver.test");
