"use client";

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  IconField,
} from "@nextlyhq/ui";
import {
  useState,
  useCallback,
  useId,
  useMemo,
  type JSX,
  type ReactNode,
} from "react";

import { loadLucideIcons } from "@admin/components/features/entries/fields/special/lucide-icon-source";
import {
  positionInList,
  sortableAnnouncements,
} from "@admin/components/features/entries/fields/structured/field-array-helpers";
import { MediaPickerDialog } from "@admin/components/features/media-library/MediaPickerDialog";
import * as Icons from "@admin/components/icons";
import { useMediaItem } from "@admin/hooks/queries/useMedia";
import { generateSlug } from "@admin/lib/fields";
import { mediaImageSrc } from "@admin/lib/media-utils";

/**
 * One choice in a select/radio-style option list. `id` is a stable key the
 * editor uses for drag reordering; it is presentation-only and surfaces that
 * persist plain `{ label, value }` pairs can strip it before writing (see
 * `withOptionIds`). `value` is what gets stored; `label` is what editors see.
 *
 * @deprecated Use `FieldSettingsPanel` from `@nextlyhq/plugin-sdk/admin`
 *   instead. Removed no earlier than 0.0.2-alpha.75, and only once the Form
 *   Builder and user custom fields use the shared picker and panel.
 */
export interface FieldOption {
  /** Stable identity for drag-and-drop; not persisted. */
  id: string;
  /** Display text shown to editors. */
  label: string;
  /** Stored value; auto-derived from the label until edited directly. */
  value: string;
  /**
   * A second line under the option's label, on a surface that offers one
   * (`descriptions`). Absent where none was added; an empty string while
   * one is open and not yet typed.
   */
  description?: string;
  /**
   * A media item drawn with the option, by id, on a surface that offers
   * images (`pictures: "images"`).
   */
  image?: string;
  /**
   * An icon drawn with the option (`"lucide:star"`), on a surface that offers
   * icons (`pictures: "icons"`).
   */
  icon?: string;
  /**
   * Whether the option stays at its place in a list shown in a new order,
   * on a surface that offers it (`keepInPlace`). Absent where it moves with
   * the rest.
   */
  keepInPlace?: boolean;
}

/** One option's picture: its image or its icon, or neither. */
type OptionPictureValue = Pick<FieldOption, "image" | "icon">;

/**
 * Props for {@link FieldOptionsEditor}. Deliberately narrow: this component
 * edits an option list and nothing else. Field-admin concerns that some
 * surfaces layer on top of options (multi-select, clearable, placeholder,
 * radio layout) are the surface's responsibility, not the kit's — keeping them
 * out is what lets every surface share one options editor without inheriting
 * another surface's storage shape.
 *
 * @deprecated Use `FieldSettingsPanel` from `@nextlyhq/plugin-sdk/admin`
 *   instead. Removed no earlier than 0.0.2-alpha.75, and only once the Form
 *   Builder and user custom fields use the shared picker and panel.
 */
export interface FieldOptionsEditorProps {
  /** The current options (controlled). */
  options: readonly FieldOption[];
  /**
   * Called with the next option list on any add, edit, reorder, import, or
   * remove. Always a new array; the editor never mutates the input.
   */
  onOptionsChange: (options: FieldOption[]) => void;
  /** Read-only surfaces: renders values but blocks every edit affordance. */
  disabled?: boolean;
  /** Show the CSV/JSON bulk-import affordance. Default `true`. */
  allowImport?: boolean;
  /**
   * Prefix for ids generated for newly added/imported options, so two editors
   * mounted at once cannot mint colliding ids. Default `"opt"`.
   */
  idPrefix?: string;
  /**
   * Offer a description under each option's label: a quiet "Add
   * description" that opens a smaller input, with a button that removes it.
   * Off by default, so a surface whose options show one line (a collection's
   * select) is unchanged.
   */
  descriptions?: boolean;
  /**
   * Offer a picture with each option: an image from the media library
   * (`"images"`) or an icon (`"icons"`), set on a line under its label.
   * Off by default, so a surface whose options are words alone is unchanged.
   */
  pictures?: "images" | "icons";
  /**
   * Mark the field's default on its option's row: a radio where the field
   * takes one answer, a checkbox on each row where it takes several. Off by
   * default, so a surface that sets its default elsewhere is unchanged.
   */
  defaults?: OptionDefaults;
  /**
   * Keep the stored values behind a "Show values" switch, each value taken
   * from its label meanwhile. The switch starts on, and stays on, while a
   * value differs from the one its label gives, or two values collide, so a
   * value set by hand is never out of sight. Off by default: values shown.
   */
  valuesSwitch?: boolean;
  /**
   * Offer a "Keep in place" box on each option's row, for a list shown in a
   * new order, so an option ("None of the above") holds its place while the
   * others move. Off by default, so a surface that keeps its options' order
   * is unchanged.
   */
  keepInPlace?: boolean;
}

/**
 * The field's default, as {@link FieldOptionsEditorProps.defaults} marks it
 * on the rows: the values chosen, and whether several may be.
 */
export interface OptionDefaults {
  /** A checkbox on each row where `true`, a radio otherwise. */
  readonly several: boolean;
  /** The values chosen as the default; none where empty. */
  readonly chosen: readonly string[];
  /** Called with the values chosen next, in the options' order. */
  readonly onDefaultsChange: (values: string[]) => void;
}

/** Mint a collision-resistant option id under the given prefix. */
function generateOptionId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Seed drag-and-drop ids onto plain `{ label, value }` data. Surfaces that
 * store option lists without ids (e.g. the Form Builder) call this once to
 * feed {@link FieldOptionsEditor} and strip the ids again on write.
 *
 * @deprecated Use `FieldSettingsPanel` from `@nextlyhq/plugin-sdk/admin`
 *   instead. Removed no earlier than 0.0.2-alpha.75, and only once the Form
 *   Builder and user custom fields use the shared picker and panel.
 */
export function withOptionIds(
  options: ReadonlyArray<{
    label: string;
    value: string;
    description?: string;
    image?: string;
    icon?: string;
    keepInPlace?: boolean;
  }>,
  idPrefix = "opt"
): FieldOption[] {
  return options.map((option, index) => ({
    id: `${idPrefix}_seed_${index}`,
    label: option.label,
    value: option.value,
    // Carried where stored, so a surface offering descriptions or pictures
    // reads them.
    ...(option.description === undefined
      ? {}
      : { description: option.description }),
    ...(option.image === undefined ? {} : { image: option.image }),
    ...(option.icon === undefined ? {} : { icon: option.icon }),
    ...(option.keepInPlace === undefined
      ? {}
      : { keepInPlace: option.keepInPlace }),
  }));
}

/** Slug-with-underscores value auto-generated from a label. */
function valueFromLabel(label: string): string {
  return generateSlug(label).replace(/-/g, "_");
}

/**
 * Parse pasted CSV into options. Each non-empty line is `label,value` or just
 * `label` (value auto-generated). Only the FIRST comma delimits label from
 * value; everything after it (including further commas) is the value, so no
 * token is silently dropped.
 */
function parseCsv(csv: string, idPrefix: string): FieldOption[] {
  return csv
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => {
      const comma = line.indexOf(",");
      const label = (comma === -1 ? line : line.slice(0, comma)).trim();
      const value = comma === -1 ? undefined : line.slice(comma + 1).trim();
      // Reject a blank label rather than importing an empty row — matches the
      // JSON import guard so both formats behave the same.
      if (!label) {
        throw new Error("Option labels must be non-empty strings");
      }
      return {
        id: generateOptionId(idPrefix),
        label,
        value: value || valueFromLabel(label),
      };
    });
}

/**
 * Parse pasted JSON into options. Accepts an array of `{ label, value }`
 * objects or an array of strings (value auto-generated). Throws a
 * human-readable message on malformed input for the import dialog to surface.
 */
function parseJson(json: string, idPrefix: string): FieldOption[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Invalid JSON format");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("JSON must be an array");
  }
  return parsed.map(item => {
    if (typeof item === "string") {
      // Reject blank strings rather than importing an empty option row.
      if (!item.trim()) {
        throw new Error("Option labels must be non-empty strings");
      }
      return {
        id: generateOptionId(idPrefix),
        label: item,
        value: valueFromLabel(item),
      };
    }
    // Arrays are objects too; exclude them so `[[]]` is rejected, not coerced.
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const record = item as {
        label?: unknown;
        name?: unknown;
        value?: unknown;
      };
      // A malformed object (missing/blank/non-string label, or a non-string
      // value) is reported as invalid instead of importing a blank row — the
      // type guards also keep a nested object from stringifying to
      // "[object Object]".
      const rawLabel = record.label ?? record.name;
      if (typeof rawLabel !== "string" || !rawLabel.trim()) {
        throw new Error("Each object must include a non-empty string label");
      }
      if (record.value !== undefined && typeof record.value !== "string") {
        throw new Error("Option values must be strings");
      }
      const value = record.value ? record.value : valueFromLabel(rawLabel);
      return { id: generateOptionId(idPrefix), label: rawLabel, value };
    }
    throw new Error("Each item must be a string or an object");
  });
}

interface SortableOptionRowProps {
  option: FieldOption;
  disabled: boolean;
  onLabelChange: (id: string, label: string) => void;
  onValueChange: (id: string, value: string) => void;
  onDelete: (id: string) => void;
  /**
   * Where the surface offers descriptions: set one (`""` opens it) or remove
   * it (`undefined`).
   */
  onDescriptionChange?: (id: string, description: string | undefined) => void;
  /** Where the surface offers pictures: which kind, and set or remove one. */
  pictures?: {
    readonly kind: "images" | "icons";
    readonly onChange: (id: string, picture: OptionPictureValue) => void;
  };
  /** Where the surface offers it: keep the option in place, or let it move. */
  onKeepInPlaceChange?: (id: string, kept: boolean) => void;
  /** Where the surface marks its default on the rows: this row's mark. */
  defaultMark: DefaultMark | undefined;
  /** Whether the stored value's input is drawn. */
  showValue: boolean;
}

/** One row's default mark: its control, whether it is on, and its toggle. */
interface DefaultMark {
  /** A radio of the list's one group, or a checkbox of its own. */
  readonly type: "radio" | "checkbox";
  readonly checked: boolean;
  /** A checkbox's toggle; a radio is chosen through its group. */
  readonly onToggle: () => void;
}

/**
 * The mark on an option's row that makes it the default: a native radio or
 * checkbox, named per option, so a keyboard and a screen reader reach each
 * one. An option with no value yet can't be a default.
 */
function OptionDefaultMark({
  option,
  disabled,
  mark,
}: {
  option: FieldOption;
  disabled: boolean;
  mark: DefaultMark;
}): JSX.Element {
  const name = optionName(option);
  const off = disabled || option.value === "";
  // Shown on hover, so the mark says what it is to a pointer too.
  if (mark.type === "radio") {
    return (
      <RadioGroupItem
        value={option.value}
        disabled={off}
        aria-label={`Make ${name} the default`}
        title="The default choice"
        className="shrink-0"
      />
    );
  }
  return (
    <Checkbox
      checked={mark.checked}
      disabled={off}
      onCheckedChange={mark.onToggle}
      aria-label={`Make ${name} a default`}
      title="A default choice"
      className="shrink-0"
    />
  );
}

/** How an option is named to a screen reader: its label, value, or "option". */
function optionName(option: FieldOption): string {
  return option.label || option.value || "option";
}

/**
 * An option's description, under its label: a quiet link that opens it, or a
 * smaller input with a button that removes it.
 */
function OptionDescription({
  option,
  disabled,
  onChange,
}: {
  option: FieldOption;
  disabled: boolean;
  onChange: (id: string, description: string | undefined) => void;
}): JSX.Element {
  const name = optionName(option);
  if (option.description === undefined) {
    return (
      <button
        type="button"
        disabled={disabled}
        // The visible words begin its name, so a person speaking "Add
        // description" reaches it; the option's name tells the rows apart.
        aria-label={`Add description to ${name}`}
        onClick={() => onChange(option.id, "")}
        className="self-start rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span aria-hidden="true">+ </span>
        Add description
      </button>
    );
  }
  return (
    // The whole line, so a box beside it in the row wraps under it.
    <div className="flex basis-full items-center gap-2">
      <Input
        aria-label={`Description of ${name}`}
        value={option.description}
        disabled={disabled}
        // Opened to be typed in at once.
        autoFocus={option.description === ""}
        onChange={event => onChange(option.id, event.target.value)}
        placeholder="A second line under the choice"
        className="h-7 flex-1 text-xs"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Remove the description of ${name}`}
        disabled={disabled}
        onClick={() => onChange(option.id, undefined)}
        className="h-7 w-7 text-muted-foreground hover:text-foreground"
      >
        <Icons.X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

/**
 * An option's picture, under its label: an image from the media library,
 * shown small with ways to change and remove it, or an icon field. A quiet
 * "Add image" where it has none yet.
 */
function OptionPicture({
  option,
  disabled,
  kind,
  onChange,
}: {
  option: FieldOption;
  disabled: boolean;
  kind: "images" | "icons";
  onChange: (id: string, picture: OptionPictureValue) => void;
}): JSX.Element {
  const name = optionName(option);
  if (kind === "icons") {
    return (
      <IconField
        value={option.icon ?? null}
        // Cleared to no icon at all, so the option is stored as words alone.
        onChange={icon => onChange(option.id, icon === null ? {} : { icon })}
        loadIcons={loadLucideIcons}
        label={`Icon of ${name}`}
        disabled={disabled}
      />
    );
  }
  return (
    <OptionImage
      option={option}
      name={name}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

/** An option's image: picked from the library, shown, changed, removed. */
function OptionImage({
  option,
  name,
  disabled,
  onChange,
}: {
  option: FieldOption;
  name: string;
  disabled: boolean;
  onChange: (id: string, picture: OptionPictureValue) => void;
}): JSX.Element {
  const [picking, setPicking] = useState(false);
  // Why the last pick wasn't kept: the library's type filter can be switched
  // to videos or documents, and a choice draws its picture as an image.
  const [refused, setRefused] = useState(false);
  const item = useMediaItem(option.image);
  const picker = (
    <>
      <MediaPickerDialog
        mode="single"
        open={picking}
        onOpenChange={setPicking}
        accept="image/*"
        onSelect={media => {
          const picked = media[0];
          const image = picked?.mimeType?.startsWith("image/") === true;
          setRefused(picked !== undefined && !image);
          if (picked !== undefined && image) {
            onChange(option.id, { image: picked.id });
          }
          setPicking(false);
        }}
      />
      {refused ? (
        <p role="alert" className="text-xs text-destructive">
          Choose an image file.
        </p>
      ) : null}
    </>
  );
  if (option.image === undefined) {
    return (
      <>
        <button
          type="button"
          disabled={disabled}
          // The visible words begin its name; the option's tells rows apart.
          aria-label={`Add image to ${name}`}
          onClick={() => setPicking(true)}
          className="self-start rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span aria-hidden="true">+ </span>
          Add image
        </button>
        {picker}
      </>
    );
  }
  const src =
    item.data === undefined
      ? undefined
      : mediaImageSrc(item.data, { purpose: "tile" });
  return (
    <div className="flex items-center gap-2">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-sm border border-border bg-muted">
        {src === undefined ? (
          <Icons.Image className="h-3.5 w-3.5 text-muted-foreground" />
        ) : (
          <img src={src} alt="" className="h-full w-full object-cover" />
        )}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Change the image of ${name}`}
        disabled={disabled}
        onClick={() => setPicking(true)}
        className="h-7 px-2 text-xs"
      >
        Change
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Remove the image of ${name}`}
        disabled={disabled}
        onClick={() => onChange(option.id, {})}
        className="h-7 w-7 text-muted-foreground hover:text-foreground"
      >
        <Icons.X className="h-3.5 w-3.5" />
      </Button>
      {picker}
    </div>
  );
}

/**
 * Whether an option keeps its place in a list shown in a new order: a box
 * with its words in sight, named by its option so the rows are told apart.
 */
function OptionKeepInPlace({
  option,
  disabled,
  onChange,
}: {
  option: FieldOption;
  disabled: boolean;
  onChange: (id: string, kept: boolean) => void;
}): JSX.Element {
  return (
    <label className="flex items-center gap-1.5 self-start text-xs text-muted-foreground">
      <Checkbox
        checked={option.keepInPlace === true}
        disabled={disabled}
        onCheckedChange={checked => onChange(option.id, checked === true)}
        // The visible words begin its name; the option's tells rows apart.
        aria-label={`Keep in place: ${optionName(option)}`}
        className="shrink-0"
      />
      Keep in place
    </label>
  );
}

function SortableOptionRow({
  option,
  disabled,
  onLabelChange,
  onValueChange,
  onDelete,
  onDescriptionChange,
  pictures,
  onKeepInPlaceChange,
  defaultMark,
  showValue,
}: SortableOptionRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: option.id, disabled });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const line = (
    <>
      <button
        type="button"
        // Named per OPTION. Every handle labelled alike is N identical
        // buttons to a reader moving by keyboard.
        aria-label={`Reorder ${optionName(option)}`}
        disabled={disabled}
        className="cursor-grab p-1 text-muted-foreground hover:text-foreground active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50"
        {...attributes}
        {...listeners}
      >
        <Icons.GripVertical className="h-4 w-4" />
      </button>
      {defaultMark === undefined ? null : (
        <OptionDefaultMark
          option={option}
          disabled={disabled}
          mark={defaultMark}
        />
      )}
      <div className="flex-1">
        <Input
          aria-label="Option label"
          value={option.label}
          disabled={disabled}
          onChange={event => onLabelChange(option.id, event.target.value)}
          placeholder="Label"
          className="h-7 text-sm"
        />
      </div>
      {showValue ? (
        <div className="flex-1">
          <Input
            aria-label="Option value"
            value={option.value}
            disabled={disabled}
            onChange={event => onValueChange(option.id, event.target.value)}
            placeholder="Value"
            className="h-7 font-mono text-sm"
          />
        </div>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Remove option"
        disabled={disabled}
        onClick={() => onDelete(option.id)}
        // Revealed on pointer hover, but also on keyboard focus (focus-within on
        // the row / focus-visible on the button) and always on touch devices
        // (hover: none), so the action is never hidden from those users.
        className="h-7 w-7 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
      >
        <Icons.Trash2 className="h-3.5 w-3.5" />
      </Button>
    </>
  );
  if (
    onDescriptionChange === undefined &&
    pictures === undefined &&
    onKeepInPlaceChange === undefined
  ) {
    return (
      <div
        ref={setNodeRef}
        style={style}
        className="group flex items-center gap-2 rounded-md border border-border bg-background p-2"
      >
        {line}
      </div>
    );
  }
  return (
    <div
      ref={setNodeRef}
      style={style}
      className="group flex flex-col gap-1.5 rounded-md border border-border bg-background p-2"
    >
      <div className="flex items-center gap-2">{line}</div>
      <OptionUnderLine
        option={option}
        disabled={disabled}
        onDescriptionChange={onDescriptionChange}
        pictures={pictures}
        onKeepInPlaceChange={onKeepInPlaceChange}
      />
    </div>
  );
}

/**
 * What sits under an option's label, lined up with it past the handle: its
 * picture, then its description and whether it keeps its place, sharing a
 * line. An open description takes the line whole, and the box wraps under it.
 */
function OptionUnderLine({
  option,
  disabled,
  onDescriptionChange,
  pictures,
  onKeepInPlaceChange,
}: Pick<
  SortableOptionRowProps,
  | "option"
  | "disabled"
  | "onDescriptionChange"
  | "pictures"
  | "onKeepInPlaceChange"
>): JSX.Element {
  return (
    <div className="flex flex-col gap-1.5 pl-8 pr-9">
      {pictures === undefined ? null : (
        <OptionPicture
          option={option}
          disabled={disabled}
          kind={pictures.kind}
          onChange={pictures.onChange}
        />
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {onDescriptionChange === undefined ? null : (
          <OptionDescription
            option={option}
            disabled={disabled}
            onChange={onDescriptionChange}
          />
        )}
        {onKeepInPlaceChange === undefined ? null : (
          <OptionKeepInPlace
            option={option}
            disabled={disabled}
            onChange={onKeepInPlaceChange}
          />
        )}
      </div>
    </div>
  );
}

/**
 * What each row needs to set its option's picture, where the surface offers
 * pictures: an option's picture is replaced whole, an image or an icon or
 * neither, so a removed one leaves no empty key behind.
 */
function usePictureRow(
  options: readonly FieldOption[],
  onOptionsChange: (options: FieldOption[]) => void,
  pictures: FieldOptionsEditorProps["pictures"]
): SortableOptionRowProps["pictures"] {
  const onChange = useCallback(
    (id: string, picture: OptionPictureValue) => {
      onOptionsChange(
        options.map(option => {
          if (option.id !== id) return option;
          const { image: _image, icon: _icon, ...rest } = option;
          return { ...rest, ...picture };
        })
      );
    },
    [options, onOptionsChange]
  );
  return useMemo(
    () => (pictures === undefined ? undefined : { kind: pictures, onChange }),
    [pictures, onChange]
  );
}

/** Whether the values are shown, why they must be, and the switch's toggle. */
interface ValuesShown {
  readonly shown: boolean;
  /** True while a value set by hand, or a collision, keeps them in sight. */
  readonly needed: boolean;
  readonly ask: (shown: boolean) => void;
}

/**
 * Whether the stored values are shown: always without the switch; with it,
 * once asked, or while a value differs from the one its label gives or two
 * values collide, so a value set by hand is never out of sight.
 */
function useValuesShown(
  options: readonly FieldOption[],
  duplicateValues: readonly string[],
  valuesSwitch: boolean | undefined
): ValuesShown {
  const [asked, ask] = useState(false);
  const needed =
    duplicateValues.length > 0 ||
    options.some(
      option =>
        option.value !== "" && option.value !== valueFromLabel(option.label)
    );
  return { shown: valuesSwitch !== true || asked || needed, needed, ask };
}

/**
 * Each row's default mark: a radio in one group where the field takes one
 * answer, a checkbox where it takes several, ticks kept in the options'
 * order whichever was ticked first.
 */
function defaultMarks(
  options: readonly FieldOption[],
  defaults: OptionDefaults | undefined
): (option: FieldOption) => DefaultMark | undefined {
  return option => {
    if (defaults === undefined) return undefined;
    const checked = defaults.chosen.includes(option.value);
    const several = (): string[] => {
      const next = new Set(defaults.chosen);
      if (checked) next.delete(option.value);
      else next.add(option.value);
      return options.map(each => each.value).filter(value => next.has(value));
    };
    return {
      type: defaults.several ? "checkbox" : "radio",
      checked,
      onToggle: () =>
        defaults.onDefaultsChange(
          defaults.several ? several() : [option.value]
        ),
    };
  };
}

/**
 * The columns' captions, above the inputs they name, as a table's headings
 * are: room over the default marks where they are drawn, and the values'
 * caption only while they are shown.
 */
function OptionCaptions({
  defaults,
  values,
}: {
  defaults: OptionDefaults | undefined;
  values: ValuesShown;
}): JSX.Element {
  return (
    <div
      data-testid="field-options-captions"
      className="flex items-center gap-2 px-2 text-xs text-muted-foreground"
    >
      <div className="w-6" />
      {/* Over the marks, which say what they are on hover. */}
      {defaults === undefined ? null : <div className="w-4" />}
      <div className="flex-1">Label (displayed)</div>
      {values.shown ? <div className="flex-1">Value (stored)</div> : null}
      <div className="w-7" />
    </div>
  );
}

/**
 * The option rows, inside one radio group where the field takes one answer,
 * so its default is one choice, moved between with the arrow keys.
 */
function DefaultGroup({
  defaults,
  children,
}: {
  defaults: OptionDefaults | undefined;
  children: ReactNode;
}): JSX.Element {
  if (defaults === undefined || defaults.several) {
    return <div className="space-y-1.5">{children}</div>;
  }
  return (
    <RadioGroup
      value={defaults.chosen[0] ?? ""}
      onValueChange={value => defaults.onDefaultsChange([value])}
      aria-label="Default choice"
      className="grid-cols-1 gap-1.5"
    >
      {children}
    </RadioGroup>
  );
}

/** "Clear default", shown while the field has one. */
function ClearDefault({
  defaults,
  disabled,
}: {
  defaults: OptionDefaults | undefined;
  disabled: boolean;
}): JSX.Element | null {
  if (defaults === undefined || defaults.chosen.length === 0) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="md"
      disabled={disabled}
      onClick={() => defaults.onDefaultsChange([])}
      className="h-6 text-xs"
    >
      Clear default
    </Button>
  );
}

/**
 * The "Show values" switch, where offered: held on, and saying why, while
 * the values are needed.
 */
function ShowValuesSwitch({
  id,
  offered,
  count,
  values,
  disabled,
}: {
  id: string;
  /** Whether the surface asks for it. */
  offered: boolean | undefined;
  /** How many options there are; drawn only once there is one. */
  count: number;
  values: ValuesShown;
  disabled: boolean;
}): JSX.Element | null {
  if (offered !== true || count === 0) return null;
  return (
    <div className="space-y-1 px-2">
      <div className="flex items-center gap-2">
        <Switch
          id={id}
          checked={values.shown}
          disabled={disabled || values.needed}
          onCheckedChange={checked => values.ask(checked === true)}
        />
        <Label htmlFor={id} className="whitespace-nowrap text-xs font-normal">
          Show values
        </Label>
      </div>
      {/* On a line of its own, so the switch's words never wrap beside it. */}
      {values.needed ? (
        <p className="text-xs text-muted-foreground">
          A value differs from its label, so values stay shown.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The Import button and its dialog: options pasted as CSV or JSON, parsed,
 * and handed on to be appended to the list.
 */
function OptionsImport({
  disabled,
  idPrefix,
  onImport,
}: {
  disabled: boolean;
  idPrefix: string;
  /** Called with the options parsed from what was pasted. */
  onImport: (options: FieldOption[]) => void;
}): JSX.Element {
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importFormat, setImportFormat] = useState<"csv" | "json">("csv");
  const [importError, setImportError] = useState<string | null>(null);

  const handleImport = useCallback(() => {
    try {
      const parsed =
        importFormat === "csv"
          ? parseCsv(importText, idPrefix)
          : parseJson(importText, idPrefix);
      if (parsed.length === 0) {
        setImportError("No options found in the pasted data");
        return;
      }
      onImport(parsed);
      setIsImportOpen(false);
      setImportText("");
      setImportError(null);
    } catch (error) {
      setImportError(
        error instanceof Error ? error.message : "Failed to parse the data"
      );
    }
  }, [importText, importFormat, idPrefix, onImport]);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="md"
        disabled={disabled}
        onClick={() => setIsImportOpen(true)}
        className="h-6 text-xs"
      >
        <Icons.Upload className="mr-1 h-3 w-3" />
        Import
      </Button>
      <Dialog open={isImportOpen} onOpenChange={setIsImportOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Import options</DialogTitle>
            <DialogDescription>
              Paste your options below. They are appended to the existing list.
            </DialogDescription>
          </DialogHeader>

          <Tabs
            value={importFormat}
            onValueChange={value => {
              setImportFormat(value as "csv" | "json");
              setImportError(null);
            }}
          >
            <TabsList>
              <TabsTrigger value="csv">CSV</TabsTrigger>
              <TabsTrigger value="json">JSON</TabsTrigger>
            </TabsList>

            <TabsContent value="csv" className="mt-3 space-y-3">
              <p className="text-xs text-muted-foreground">
                One line per option.{" "}
                <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">
                  Label,value
                </code>{" "}
                or just{" "}
                <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">
                  Label
                </code>{" "}
                (value auto-generated).
              </p>
              <Textarea
                aria-label="CSV options"
                value={importText}
                onChange={event => {
                  setImportText(event.target.value);
                  setImportError(null);
                }}
                placeholder={`Draft,draft\nPublished,published\nArchived`}
                className="min-h-[150px] font-mono text-sm"
              />
            </TabsContent>

            <TabsContent value="json" className="mt-3 space-y-3">
              <p className="text-xs text-muted-foreground">
                Array of{" "}
                <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">
                  {`{label, value}`}
                </code>{" "}
                objects, or array of strings (value auto-generated).
              </p>
              <Textarea
                aria-label="JSON options"
                value={importText}
                onChange={event => {
                  setImportText(event.target.value);
                  setImportError(null);
                }}
                placeholder={`[{"label":"Draft","value":"draft"}]`}
                className="min-h-[150px] font-mono text-sm"
              />
            </TabsContent>
          </Tabs>

          {importError && (
            // role="alert" so the dynamically rendered import error is
            // announced to screen readers when it appears.
            <div
              role="alert"
              className="flex items-center gap-2 text-xs text-destructive"
            >
              <Icons.AlertTriangle className="h-3.5 w-3.5" />
              {importError}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsImportOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleImport}
              disabled={!importText.trim()}
            >
              Import options
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Controlled, storage-agnostic editor for a list of select/radio-style
 * options. Editors can add, remove, drag to reorder, and bulk-import options;
 * the stored value is auto-derived from the label until edited, and every
 * stored value that collides with another is reported as a group so fixing one
 * duplicate does not surprise the editor with the next on resubmit.
 *
 * This is a kit primitive shared by every field-building surface (the Schema
 * Builder, the Form Builder, and plugin admin UIs via
 * `@nextlyhq/plugin-sdk/admin`). It owns only the option list; a surface that
 * also needs field-admin knobs (multi-select, clearable, placeholder, radio
 * layout) renders those itself around this component.
 *
 * @deprecated Use `FieldSettingsPanel` from `@nextlyhq/plugin-sdk/admin`
 *   instead. Removed no earlier than 0.0.2-alpha.75, and only once the Form
 *   Builder and user custom fields use the shared picker and panel.
 */
export function FieldOptionsEditor({
  options,
  onOptionsChange,
  disabled = false,
  allowImport = true,
  idPrefix = "opt",
  descriptions = false,
  pictures,
  defaults,
  valuesSwitch,
  keepInPlace = false,
}: FieldOptionsEditorProps): JSX.Element {
  // The switch's own id, so two editors' labels never name one another's.
  const switchId = useId();

  // Said about the OPTION by its label -- a reader hears "Picked up Draft,
  // position 1 of 3", not the generated option id.
  const optionIds = options.map(option => option.id);
  const announcements = sortableAnnouncements({
    describe: ({ id }) => {
      const option = options.find(o => o.id === id);
      // The same fallback the handle uses, so an option added and dragged
      // before it has a label or value is still "option" and not a blank.
      return option ? option.label || option.value || "option" : undefined;
    },
    place: ({ id }) => positionInList(optionIds, id),
  });

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Every stored value that appears more than once, reported whole so a batch
  // of collisions is fixed in one pass rather than surfacing one at a time.
  const duplicateValues = useMemo(() => {
    const counts = new Map<string, number>();
    for (const option of options) {
      const value = option.value.trim();
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return [...counts.entries()]
      .filter(([, count]) => count > 1)
      .map(([value]) => value);
  }, [options]);

  const values = useValuesShown(options, duplicateValues, valuesSwitch);
  const markFor = defaultMarks(options, defaults);

  const handleAdd = useCallback(() => {
    onOptionsChange([
      ...options,
      { id: generateOptionId(idPrefix), label: "", value: "" },
    ]);
  }, [options, onOptionsChange, idPrefix]);

  const handleValueChange = useCallback(
    (id: string, value: string) => {
      onOptionsChange(
        options.map(option =>
          option.id === id ? { ...option, value } : option
        )
      );
    },
    [options, onOptionsChange]
  );

  // Editing a label re-derives the value only while the value still tracks the
  // label (blank or previously auto-generated); a hand-edited value is left
  // alone.
  const handleLabelChange = useCallback(
    (id: string, label: string) => {
      onOptionsChange(
        options.map(option => {
          if (option.id !== id) return option;
          const tracksLabel =
            !option.value || option.value === valueFromLabel(option.label);
          return {
            ...option,
            label,
            value: tracksLabel ? valueFromLabel(label) : option.value,
          };
        })
      );
    },
    [options, onOptionsChange]
  );

  // A description opened, typed or removed; removing leaves the option as it
  // was before one was added, with no description key at all.
  const handleDescriptionChange = useCallback(
    (id: string, description: string | undefined) => {
      onOptionsChange(
        options.map(option => {
          if (option.id !== id) return option;
          if (description !== undefined) return { ...option, description };
          const { description: _removed, ...rest } = option;
          return rest;
        })
      );
    },
    [options, onOptionsChange]
  );

  // Kept in place, or moving with the rest again, which is stored as no key
  // at all, as an option saved before the setting is.
  const handleKeepInPlaceChange = useCallback(
    (id: string, kept: boolean) => {
      onOptionsChange(
        options.map(option => {
          if (option.id !== id) return option;
          if (kept) return { ...option, keepInPlace: true };
          const { keepInPlace: _moving, ...rest } = option;
          return rest;
        })
      );
    },
    [options, onOptionsChange]
  );

  const handleDelete = useCallback(
    (id: string) => {
      onOptionsChange(options.filter(option => option.id !== id));
    },
    [options, onOptionsChange]
  );

  const pictureRow = usePictureRow(options, onOptionsChange, pictures);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const from = options.findIndex(option => option.id === active.id);
      const to = options.findIndex(option => option.id === over.id);
      if (from === -1 || to === -1) return;
      onOptionsChange(arrayMove([...options], from, to));
    },
    [options, onOptionsChange]
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label className="text-xs font-medium">Options</Label>
        <div className="flex items-center gap-1">
          <ClearDefault defaults={defaults} disabled={disabled} />
          {allowImport && (
            <OptionsImport
              disabled={disabled}
              idPrefix={idPrefix}
              onImport={parsed => onOptionsChange([...options, ...parsed])}
            />
          )}
          <Button
            type="button"
            variant="ghost"
            size="md"
            disabled={disabled}
            onClick={handleAdd}
            className="h-6 text-xs"
          >
            <Icons.Plus className="mr-1 h-3 w-3" />
            Add
          </Button>
        </div>
      </div>

      {/* The columns' captions, above the inputs they name, as a table's
          headings are. */}
      {options.length > 0 && (
        <OptionCaptions defaults={defaults} values={values} />
      )}

      <ShowValuesSwitch
        id={switchId}
        offered={valuesSwitch}
        count={options.length}
        values={values}
        disabled={disabled}
      />

      {options.length > 0 ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          accessibility={{ announcements }}
        >
          <SortableContext
            items={optionIds}
            strategy={verticalListSortingStrategy}
          >
            <DefaultGroup defaults={defaults}>
              {options.map(option => (
                <SortableOptionRow
                  key={option.id}
                  option={option}
                  disabled={disabled}
                  onLabelChange={handleLabelChange}
                  onValueChange={handleValueChange}
                  onDelete={handleDelete}
                  {...(descriptions
                    ? { onDescriptionChange: handleDescriptionChange }
                    : {})}
                  {...(pictureRow === undefined
                    ? {}
                    : { pictures: pictureRow })}
                  {...(keepInPlace
                    ? { onKeepInPlaceChange: handleKeepInPlaceChange }
                    : {})}
                  defaultMark={markFor(option)}
                  showValue={values.shown}
                />
              ))}
            </DefaultGroup>
          </SortableContext>
        </DndContext>
      ) : (
        <p className="text-xs text-muted-foreground">
          No options yet &mdash; use Add or Import above.
        </p>
      )}

      {duplicateValues.length > 0 && (
        <p role="alert" className="text-xs text-destructive">
          Duplicate values:{" "}
          {duplicateValues.map(value => `"${value}"`).join(", ")}. Each
          option&apos;s stored value must be unique.
        </p>
      )}
    </div>
  );
}
