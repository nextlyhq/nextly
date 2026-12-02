/**
 * The drawer a list of fields opens a field's settings in, and where it opens.
 *
 * @module components/field-ui/field-settings-drawer
 */
export { FieldSettingsDrawer } from "./FieldSettingsDrawer";
export type { FieldSettingsDrawerProps } from "./FieldSettingsDrawer";
export {
  FIELD_DRAWER_OVER_LIST_QUERY,
  FIELD_DRAWER_WIDE_QUERY,
  fieldDrawerPlacement,
} from "./placement";
export type { FieldDrawerPlacement } from "./placement";
export { useElementWidth } from "./use-element-width";
