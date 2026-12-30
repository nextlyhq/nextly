/**
 * A schema whose fields are kept from a reader in every way there is, for the tests of who is told
 * about which: declared hidden, a password, and a read rule that says no, asks who reads, needs
 * the entry or throws, each at the top, in a group, in a repeater and in a field group.
 */
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  password,
  relationship,
  repeater,
  select,
  text,
} from "../../../config";

export const EVERYTHING = "rf_everything";
/** Its code rule lets no one but a super-admin read it. */
export const UNREADABLE = "rf_unreadable";
export const BANNER = "rf_banner";
const CARD = "rf_card";
const QUOTE = "rf_quote";

const refused = () => text({ name: "refused", access: { read: () => false } });
const hidden = () => text({ name: "hidden", admin: { hidden: true } });
/** Read by anyone signed in, a person or a key. */
const signedIn = () =>
  text({ name: "signedIn", access: { read: ({ user }) => user !== null } });

/** The collections, Singles and field groups, as `createTestNextly` takes them. */
export function readableFieldsSite() {
  return {
    seedPublic: true,
    fieldGroups: [
      defineFieldGroup({
        slug: CARD,
        fields: [text({ name: "heading" }), refused(), signedIn(), hidden()],
      }),
      defineFieldGroup({
        slug: QUOTE,
        fields: [text({ name: "line" }), refused()],
      }),
    ],
    collections: [
      defineCollection({
        slug: EVERYTHING,
        dbName: "rf_everything",
        access: { read: () => true },
        fields: [
          text({ name: "title" }),
          select({
            name: "kind",
            options: [
              { label: "News", value: "news" },
              // Named as a field of the collection that is withheld.
              { label: "Refused", value: "refused" },
            ],
          }),
          relationship({
            name: "author",
            relationTo: [EVERYTHING, UNREADABLE],
          }),
          refused(),
          signedIn(),
          text({
            name: "byEntry",
            access: { read: ({ data }) => data?.title === "Open" },
          }),
          text({
            name: "throwing",
            access: {
              read: () => {
                throw new Error("a rule that fails");
              },
            },
          }),
          hidden(),
          password({ name: "pin" }),
          group({
            name: "seo",
            fields: [
              text({ name: "summary" }),
              refused(),
              hidden(),
              group({
                name: "nested",
                fields: [text({ name: "deep" }), refused()],
              }),
            ],
          }),
          repeater({
            name: "parts",
            fields: [text({ name: "word" }), refused(), hidden()],
          }),
          fieldGroup({ name: "card", component: CARD }),
          fieldGroup({
            name: "zone",
            components: [CARD, QUOTE],
            repeatable: true,
          }),
        ],
      }),
      defineCollection({
        slug: UNREADABLE,
        dbName: "rf_unreadable",
        access: { read: () => false },
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: BANNER,
        access: { read: () => true },
        fields: [text({ name: "headline" }), refused(), hidden()],
      }),
    ],
  };
}
