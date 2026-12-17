/**
 * The short mark a field list row draws in its type box, by the field's type:
 * the board's marks for the types it draws ("Aa" for text, "¶" for long text,
 * "IMG" for an image or file, "DATE", "LINK", and the rest), and a mark in
 * the same style for the core types it doesn't and for the types only a form
 * offers (a file a visitor sends, a phone number, a consent box).
 *
 * Read from the field's stored type only, never its words: the plain type
 * name beside the mark comes from the catalog, so renaming a type there
 * changes no mark here.
 *
 * @module components/field-ui/field-list-row/type-marks
 */

/** Each type's mark: the core types, then the types a form adds. */
const TYPE_MARKS: Readonly<Record<string, string>> = {
  text: "Aa",
  textarea: "¶",
  richText: "RT",
  email: "@",
  password: "***",
  code: "</>",
  icon: "ICO",
  number: "123",
  checkbox: "✓",
  date: "DATE",
  select: "SEL",
  radio: "OPT",
  upload: "IMG",
  relationship: "LINK",
  repeater: "REP",
  group: "GRP",
  json: "{}",
  component: "FG",
  fieldGroup: "FG",
  chips: "TAG",
  blocks: "BLK",
  // The types only a form offers, so a form's list marks them as plainly as
  // the core types rather than with their first letters.
  file: "FILE",
  phone: "TEL",
  url: "URL",
  time: "TIME",
  hidden: "HID",
  consent: "OK",
};

/**
 * The mark for a field of `type`. A type with none of its own (a plugin's)
 * gets its first three letters in capitals, so every row has a mark of the
 * same size and none is left empty.
 */
export function fieldTypeMark(type: string): string {
  const mark = TYPE_MARKS[type];
  if (mark !== undefined) return mark;
  const letters = type
    .replace(/[^a-z]/gi, "")
    .slice(0, 3)
    .toUpperCase();
  return letters === "" ? "?" : letters;
}
