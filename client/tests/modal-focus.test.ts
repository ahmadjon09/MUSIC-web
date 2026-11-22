// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { rememberOpener, takeOpener } from '../src/modals/focus';

afterEach(() => { document.body.replaceChildren(); });
it('captures the opener before the router makes the background inert', () => {
  const button = document.createElement('button');
  document.body.append(button);
  button.focus();
  rememberOpener('language');
  button.blur();
  expect(takeOpener('language')).toBe(button);
  expect(takeOpener('language')).toBeUndefined();
});
it('does not retain an unbounded number of detached opener references', () => {
  for (let i = 0; i < 40; i++) {
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    rememberOpener(`dialog-${i}`);
  }
  expect(takeOpener('dialog-0')).toBeUndefined();
  expect(takeOpener('dialog-39')).toBeInstanceOf(HTMLElement);
});
