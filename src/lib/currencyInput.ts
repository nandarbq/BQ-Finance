import { useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";

const MAX_DIGITS = 15;

export function stripToDigits(value: string): string {
  return value.replace(/[^0-9]/g, "");
}

export function formatDigits(digits: string): string {
  const clean = stripToDigits(digits).slice(0, MAX_DIGITS);
  if (!clean) return "";
  const groups: string[] = [];
  for (let end = clean.length; end > 0; end -= 3) {
    groups.unshift(clean.slice(Math.max(0, end - 3), end));
  }
  return groups.join(".");
}

export function countDigitsBefore(value: string, offset: number): number {
  const end = Math.max(0, Math.min(offset, value.length));
  let count = 0;
  for (let i = 0; i < end; i++) {
    if (value[i] >= "0" && value[i] <= "9") count++;
  }
  return count;
}

export function caretOffsetForDigitIndex(formatted: string, caretDigitIndex: number): number {
  let digits = 0;
  for (let i = 0; i < formatted.length; i++) {
    if (digits === caretDigitIndex) return i;
    if (formatted[i] >= "0" && formatted[i] <= "9") digits++;
  }
  return formatted.length;
}

export function applyCurrencyInputChange(
  prevDigits: string,
  nextValue: string,
  selectionStart: number | null,
  inputType?: string
): { digits: string; caret: number } {
  const cleanNext = stripToDigits(nextValue).slice(0, MAX_DIGITS);
  if (selectionStart == null) {
    return { digits: cleanNext, caret: formatDigits(cleanNext).length };
  }

  const prevFormatted = formatDigits(prevDigits);

  if (nextValue.length === prevFormatted.length - 1) {
    const k = Math.max(0, Math.min(selectionStart, prevFormatted.length - 1));
    if (prevFormatted.slice(0, k) + prevFormatted.slice(k + 1) === nextValue) {
      const removed = prevFormatted[k];
      const digitIndex = countDigitsBefore(prevFormatted, k);
      if (removed === ".") {
        return {
          digits: prevDigits,
          caret: inputType === "deleteContentForward" ? k + 1 : k,
        };
      }
      const digits = prevDigits.slice(0, digitIndex) + prevDigits.slice(digitIndex + 1);
      return { digits, caret: caretOffsetForDigitIndex(formatDigits(digits), digitIndex) };
    }
  }

  if (nextValue.length === prevFormatted.length + 1) {
    const k = Math.max(0, Math.min(selectionStart - 1, nextValue.length - 1));
    if (nextValue.slice(0, k) + nextValue.slice(k + 1) === prevFormatted) {
      const inserted = nextValue[k];
      if (inserted === ".") {
        return {
          digits: prevDigits,
          caret: caretOffsetForDigitIndex(prevFormatted, countDigitsBefore(nextValue, selectionStart)),
        };
      }
      const digitIndex = Math.max(0, countDigitsBefore(nextValue, selectionStart) - 1);
      const digits = (prevDigits.slice(0, digitIndex) + inserted + prevDigits.slice(digitIndex)).slice(0, MAX_DIGITS);
      return { digits, caret: caretOffsetForDigitIndex(formatDigits(digits), digitIndex + 1) };
    }
  }

  return {
    digits: cleanNext,
    caret: caretOffsetForDigitIndex(formatDigits(cleanNext), countDigitsBefore(nextValue, selectionStart)),
  };
}

export function useCurrencyAmountInput(initialValue = "") {
  const [digits, setDigitsState] = useState(() => stripToDigits(initialValue));
  const activeInput = useRef<HTMLInputElement | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const formatted = formatDigits(digits);

  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    pendingCaret.current = null;
    const el = activeInput.current;
    if (caret == null || !el || document.activeElement !== el) return;
    const pos = Math.min(caret, el.value.length);
    el.setSelectionRange(pos, pos);
  }, [formatted]);

  function onChange(e: ChangeEvent<HTMLInputElement>) {
    const el = e.target;
    activeInput.current = el;
    const inputType = (e.nativeEvent as InputEvent).inputType;
    const result = applyCurrencyInputChange(digits, el.value, el.selectionStart, inputType);
    if (result.digits === digits) {
      pendingCaret.current = null;
      const pos = Math.min(result.caret, formatted.length);
      el.setSelectionRange(pos, pos);
      return;
    }
    pendingCaret.current = result.caret;
    setDigitsState(result.digits);
  }

  function setDigits(next: string) {
    pendingCaret.current = null;
    setDigitsState(stripToDigits(next).slice(0, MAX_DIGITS));
  }

  return {
    digits,
    formatted,
    amount: parseInt(digits || "0", 10) || 0,
    setDigits,
    onChange,
  };
}
