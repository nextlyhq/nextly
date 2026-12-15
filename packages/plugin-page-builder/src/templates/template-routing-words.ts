/**
 * Who may set a collection template's address, said the one way: by the
 * permission's name as Roles lists it, so an admin knows what to grant. Its
 * own module with no imports, so the admin screens read it without the
 * routing rule's server code; the rule's test holds the name to the
 * permission it declares.
 *
 * @module templates/template-routing-words
 */

/** The permission's name, as `MANAGE_TEMPLATE_ROUTING_DECLARATION` labels it. */
export const MANAGE_TEMPLATE_ROUTING_LABEL: string = "Manage template routing";

/** "Someone with the “Manage template routing” permission". */
const WITH_THE_PERMISSION = `Someone with the “${MANAGE_TEMPLATE_ROUTING_LABEL}” permission`;

/** What each place says of who may set the address. */
export const TEMPLATE_ROUTING_WORDS: {
  readonly onlyTheyCanSetThis: string;
  readonly onlyTheyCanChange: string;
  readonly theyCanSetTheAddress: string;
  readonly theyCanSetIt: string;
  readonly alternateHasNoAddress: string;
} = {
  // The address field, read-only to someone without it.
  onlyTheyCanSetThis: `Only ${lowerFirst(WITH_THE_PERMISSION)} can set or change this address.`,
  // The design card and the template dialog, under an address shown.
  onlyTheyCanChange: `Only ${lowerFirst(WITH_THE_PERMISSION)} can change it.`,
  // The design card, in place of "Set the address".
  theyCanSetTheAddress: `${WITH_THE_PERMISSION} can set the address.`,
  // Publishing a template whose collection has no address yet.
  theyCanSetIt: `${WITH_THE_PERMISSION} can set it.`,
  // An alternate's form, in place of the address it does not have.
  alternateHasNoAddress:
    "This template has no address of its own: entries that pick it are served at the address of their collection's default template.",
};

/** "someone …", for the middle of a sentence. */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
