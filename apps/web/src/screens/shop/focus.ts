/** The `ref` of a heading that comes in place of the button with the focus, so that a screen reader goes on there. */
export const takeFocus = (heading: HTMLElement | null): void => heading?.focus();
