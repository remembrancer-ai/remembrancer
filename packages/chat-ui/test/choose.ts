import { fireEvent } from '@testing-library/react';

const optionsIn = (dropdown: HTMLElement): HTMLElement[] => {
  if (dropdown.getAttribute('aria-expanded') !== 'true') fireEvent.click(dropdown);
  return [...dropdown.parentElement!.querySelectorAll<HTMLElement>('[role=option]')];
};

/** Opens a dropdown and presses the option with this value, as a person would. For every package's tests. */
export function choose(dropdown: HTMLElement, value: string): void {
  const option = optionsIn(dropdown).find((one) => one.dataset['value'] === value);
  if (!option) throw new Error(`"${dropdown.getAttribute('aria-label')}" has no option "${value}"`);
  fireEvent.click(option);
}

/** What a dropdown offers. It is left open, so that `waitFor` can ask again: closing it would be a change to wait for. */
export function optionsOf(dropdown: HTMLElement): Array<{ value: string; text: string }> {
  return optionsIn(dropdown).map((one) => ({ value: one.dataset['value']!, text: one.textContent! }));
}
