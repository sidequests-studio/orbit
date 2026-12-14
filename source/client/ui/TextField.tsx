import { Input } from './input';
export function TextField({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
  autoComplete,
  maxLength,
  verbatim = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  autoComplete?: string;
  maxLength?: number;
  /** Exactly as typed: a phone keyboard doesn't capitalise or "correct" it (a username, a code). */
  verbatim?: boolean;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <Input
        type={type}
        autoComplete={autoComplete}
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        {...(verbatim ? { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } : {})}
      />
    </label>
  );
}
