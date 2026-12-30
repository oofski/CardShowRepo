'use client';
import { type ReactNode, useId, useState } from 'react';

import { Icon } from './icons.tsx';

interface SearchFieldProps {
  /** What is searched, for a screen reader: "Search cards" */
  label: string;
  placeholder?: string;
  /** What was searched last, such as from the address. */
  value: string;
  /** After the key "Search" of the phone, and when somebody empties the field. A hall shares few searches at a time. */
  onSearch: (text: string) => void;
  /** With each letter, only for what is on the phone already. */
  onText?: (text: string) => void;
  /** At the end of the field, such as the link to look up a slab. */
  children?: ReactNode;
}

export function SearchField({
  label,
  placeholder,
  value,
  onSearch,
  onText,
  children,
}: SearchFieldProps) {
  const id = useId();
  const [present, setPresent] = useState({ value, text: value });
  // Another search came from outside, with the back button for example.
  if (present.value !== value) setPresent({ value, text: value });
  return (
    <form
      className="search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(present.text.trim());
      }}
    >
      <Icon name="search" />
      <label className="sr" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        placeholder={placeholder}
        value={present.text}
        onChange={(event) => {
          const text = event.target.value;
          setPresent({ value, text });
          onText?.(text);
          if (text === '' && value !== '') onSearch('');
        }}
      />
      {children}
    </form>
  );
}
