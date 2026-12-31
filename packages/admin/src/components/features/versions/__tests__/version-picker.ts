/**
 * Working the comparison page's two version choices, "Compare" and "with",
 * as a person does: open the control, read or choose an option. The same
 * whether the choice is a plain list or, past ten versions, a searchable one.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

export type PickerName = "Compare" | "with";

/** The control itself, by its name. */
export const picker = (name: PickerName): HTMLElement =>
  screen.getByRole("combobox", { name });

/** What the control holds: a version's number, or a baseline's name. */
export const pickedValue = (name: PickerName): string | null =>
  picker(name).getAttribute("data-value");

/** A version's option, by the number it ends with ("… · v9"). */
export const versionOption = (versionNo: number): RegExp =>
  new RegExp(`· v${versionNo}$`);

/** Opens the control and returns its list. */
export async function openPicker(
  name: PickerName
): Promise<ReturnType<typeof within>> {
  await userEvent.click(picker(name));
  return within(await screen.findByRole("listbox"));
}

/** Every option the control offers, by the words it reads as; then closed. */
export async function pickerOptions(name: PickerName): Promise<string[]> {
  const list = await openPicker(name);
  const options = list
    .getAllByRole("option")
    .map((option: HTMLElement) => option.textContent ?? "");
  await userEvent.keyboard("{Escape}");
  return options;
}

/** Whether the options name version `versionNo`. */
export const offersVersion = (
  options: readonly string[],
  versionNo: number
): boolean => options.some(option => versionOption(versionNo).test(option));

/** Chooses an option: a version by its number, else by its words. */
export async function choose(
  name: PickerName,
  option: number | string | RegExp
): Promise<void> {
  const list = await openPicker(name);
  await userEvent.click(
    list.getByRole("option", {
      name: typeof option === "number" ? versionOption(option) : option,
    })
  );
}
