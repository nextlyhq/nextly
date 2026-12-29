/**
 * Which of a form's fields its conditions hide, for a given set of answers.
 *
 * One answer for every place that needs it: the submission's checks, which
 * must not ask for a field the visitor was never shown, and the admin's
 * preview, which must refuse exactly what the site refuses.
 *
 * @module utils/condition-visibility
 */
export { fieldsHiddenByCondition } from "./evaluate-conditions";
