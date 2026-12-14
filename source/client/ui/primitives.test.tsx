// @vitest-environment jsdom
import { createRef, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { afterEach, expect, test, vi } from 'vitest';
import { Button } from './button';
import { Input } from './input';
import { Textarea } from './textarea';
import { TextField } from './TextField';

afterEach(cleanup);

test('the shared button preserves form submission, disabled behavior and its native ref', async () => {
  const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
  const ref = createRef<HTMLButtonElement>();
  const view = render(
    <form onSubmit={submit}>
      <Button ref={ref} type="submit">
        Submit
      </Button>
    </form>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Submit' }));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(ref.current).toBe(screen.getByRole('button', { name: 'Submit' }));
  view.rerender(
    <form onSubmit={submit}>
      <Button disabled type="submit">
        Submit
      </Button>
    </form>,
  );
  await user.click(screen.getByRole('button', { name: 'Submit' }));
  expect(submit).toHaveBeenCalledTimes(1);
});

test('Radix can clone and focus a shared button trigger without creating nested buttons', async () => {
  const ref = createRef<HTMLButtonElement>();
  render(
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button ref={ref}>Open actions</Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content>
          <DropdownMenu.Item>Pin message</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>,
  );
  ref.current!.focus();
  expect(document.activeElement).toBe(ref.current);
  fireEvent.keyDown(ref.current!, { key: 'ArrowDown' });
  expect(await screen.findByRole('menuitem', { name: 'Pin message' })).toBeTruthy();
  expect(ref.current!.querySelector('button')).toBeNull();
});

test('shared inputs preserve controlled values, native validation and label association', async () => {
  const ref = createRef<HTMLInputElement>();
  function Field() {
    const [value, setValue] = useState('');
    return (
      <label>
        Account name
        <Input
          ref={ref}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          minLength={3}
          required
          autoComplete="username"
        />
      </label>
    );
  }
  render(<Field />);
  const input = screen.getByRole('textbox', { name: 'Account name' }) as HTMLInputElement;
  expect(input.checkValidity()).toBe(false);
  await userEvent.setup().type(input, 'robin');
  expect(input.value).toBe('robin');
  expect(input.checkValidity()).toBe(true);
  expect(ref.current).toBe(input);
  expect(input.autocomplete).toBe('username');
});

test('the shared textarea forwards selection and composition events used by the composer', () => {
  const ref = createRef<HTMLTextAreaElement>();
  const start = vi.fn(),
    end = vi.fn(),
    key = vi.fn();
  render(
    <Textarea
      ref={ref}
      aria-label="Message"
      defaultValue="first line\nsecond line"
      onCompositionStart={start}
      onCompositionEnd={end}
      onKeyDown={key}
    />,
  );
  const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
  ref.current!.setSelectionRange(0, 5);
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(5);
  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  fireEvent.compositionEnd(input);
  expect(start).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledTimes(1);
  expect(key.mock.calls[0][0].nativeEvent.isComposing).toBe(true);
});

test('0.80: a verbatim text field keeps what is typed (no phone capitals, corrections or spellcheck)', () => {
  render(
    <>
      <TextField label="USERNAME" value="" onChange={() => {}} verbatim />
      <TextField label="DISPLAY NAME" value="" onChange={() => {}} />
    </>,
  );
  const username = screen.getByLabelText('USERNAME');
  expect(username.getAttribute('autocapitalize')).toBe('none');
  expect(username.getAttribute('autocorrect')).toBe('off');
  expect(username.getAttribute('spellcheck')).toBe('false');
  expect(screen.getByLabelText('DISPLAY NAME').hasAttribute('autocapitalize')).toBe(false);
});
