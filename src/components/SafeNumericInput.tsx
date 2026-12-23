import {useEffect, useRef, useState} from 'react';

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
  autoFocus?: boolean;
  enterKeyHint?: 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send';
  onEnter?: () => void;
  allowFormSubmit?: boolean;
  resetKey?: string | number;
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
  autoFocus = false,
  enterKeyHint = 'done',
  onEnter,
  allowFormSubmit = false,
  resetKey,
}: SafeNumericInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [draftText, setDraftText] = useState('');
  const prevResetKeyRef = useRef(resetKey);

  useEffect(() => {
    if (!autoFocus || disabled) return;
    const raf = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      try {
        el.focus();
        el.select();
      } catch {
        // Ignore focus/selection issues on restricted browsers
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [autoFocus, disabled]);

  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    const el = inputRef.current;
    if (!el) return;
    const nextClean = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
    const nextText = (nullable && isEmpty) || nextClean === 0 ? '' : String(nextClean);
    if (document.activeElement === el) {
      setIsFocused(true);
      setDraftText(nextText);
      requestAnimationFrame(() => {
        try {
          el.select();
        } catch {
          // Ignore selection errors on unsupported inputs
        }
      });
    } else {
      setIsFocused(false);
      setDraftText('');
    }
  }, [resetKey, value, nullable, isEmpty]);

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
      ref={inputRef}
      id={id}
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      enterKeyHint={enterKeyHint}
      autoFocus={autoFocus}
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
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return;
        if (onEnter) {
          e.preventDefault();
          onEnter();
        } else if (!allowFormSubmit) {
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        setIsFocused(false);
        setDraftText('');
      }}
      className={className}
    />
  );
}

