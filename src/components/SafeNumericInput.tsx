import {useState} from 'react';

interface SafeNumericInputProps {
  value: number;
  onChange: (nextValue: number) => void;
  ariaLabel?: string;
  id?: string;
  placeholder?: string;
  className?: string;
  formatDisplay?: (value: number) => string;
  nullable?: boolean;
  isEmpty?: boolean;
  onClearNullable?: () => void;
  disabled?: boolean;
}

export function SafeNumericInput({
  value,
  onChange,
  ariaLabel,
  id,
  placeholder = '0',
  className = '',
  formatDisplay,
  nullable = false,
  isEmpty = false,
  onClearNullable,
  disabled = false,
}: SafeNumericInputProps) {
  const [isFocused, setIsFocused] = useState(false);
  const [draftText, setDraftText] = useState('');

  const cleanValue = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;

  const displayValue = isFocused
    ? draftText
    : nullable && isEmpty
      ? ''
      : formatDisplay
        ? formatDisplay(cleanValue)
        : String(cleanValue);

  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      disabled={disabled}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={displayValue}
      onFocus={(e) => {
        setIsFocused(true);
        const startText =
          (nullable && isEmpty) || cleanValue === 0 ? '' : String(cleanValue);
        setDraftText(startText);
        const target = e.currentTarget;
        requestAnimationFrame(() => {
          try {
            target.select();
          } catch {
            // Ignore selection errors on unsupported inputs
          }
        });
      }}
      onChange={(e) => {
        const digits = e.target.value.replace(/[^0-9]/g, '');
        if (!digits) {
          setDraftText('');
          if (nullable && onClearNullable) {
            onClearNullable();
          } else {
            onChange(0);
          }
          return;
        }
        const parsed = parseInt(digits, 10);
        const safeNum = Number.isNaN(parsed) ? 0 : Math.max(0, parsed);
        setDraftText(safeNum === 0 ? '' : String(safeNum));
        onChange(safeNum);
      }}
      onBlur={() => {
        setIsFocused(false);
        setDraftText('');
      }}
      className={className}
    />
  );
}
