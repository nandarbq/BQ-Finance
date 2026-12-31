import { describe, expect, it } from "vitest";
import {
  applyCurrencyInputChange,
  caretOffsetForDigitIndex,
  countDigitsBefore,
  formatDigits,
  stripToDigits,
} from "./currencyInput";

function edit(prevDigits: string, nextValue: string, selectionStart: number | null, inputType?: string) {
  const result = applyCurrencyInputChange(prevDigits, nextValue, selectionStart, inputType);
  return { ...result, display: formatDigits(result.digits) };
}

describe("currencyInput - formatDigits", () => {
  it("groups digits from the right with Indonesian thousands separators", () => {
    expect(formatDigits("")).toBe("");
    expect(formatDigits("5")).toBe("5");
    expect(formatDigits("5000")).toBe("5.000");
    expect(formatDigits("1234567")).toBe("1.234.567");
  });

  it("preserves leading zeros so remaining digits stay visible after deletion", () => {
    expect(formatDigits("0")).toBe("0");
    expect(formatDigits("000")).toBe("000");
    expect(formatDigits("0000")).toBe("0.000");
  });

  it("strips non-digits and caps length", () => {
    expect(stripToDigits("Rp 1.234.567")).toBe("1234567");
    expect(formatDigits("123456789012345678")).toBe("123.456.789.012.345");
  });
});

describe("currencyInput - applyCurrencyInputChange", () => {
  it("deletes the leading digit without wiping the remaining zeros", () => {
    expect(edit("5000", ".000", 0, "deleteContentBackward")).toEqual({
      digits: "000",
      display: "000",
      caret: 0,
    });
    expect(edit("000", "3000", 1, "insertText")).toEqual({
      digits: "3000",
      display: "3.000",
      caret: 1,
    });
  });

  it("deletes the digit at the caret position", () => {
    expect(edit("5000", "5.00", 4, "deleteContentBackward")).toEqual({
      digits: "500",
      display: "500",
      caret: 3,
    });
    expect(edit("1234", "1.34", 2, "deleteContentBackward")).toEqual({
      digits: "134",
      display: "134",
      caret: 1,
    });
    expect(edit("5000", ".000", 0, "deleteContentForward")).toEqual({
      digits: "000",
      display: "000",
      caret: 0,
    });
  });

  it("keeps the value when a thousands separator is deleted and moves the caret", () => {
    expect(edit("5000", "5000", 1, "deleteContentBackward")).toEqual({
      digits: "5000",
      display: "5.000",
      caret: 1,
    });
    expect(edit("5000", "5000", 1, "deleteContentForward")).toEqual({
      digits: "5000",
      display: "5.000",
      caret: 2,
    });
  });

  it("inserts typed and pasted digits at the right place", () => {
    expect(edit("5000", "53.000", 2, "insertText")).toEqual({
      digits: "53000",
      display: "53.000",
      caret: 2,
    });
    expect(edit("", "1.234.567", 9, "insertFromPaste")).toEqual({
      digits: "1234567",
      display: "1.234.567",
      caret: 9,
    });
  });

  it("handles full clear and missing selection", () => {
    expect(edit("5000", "", 0, "deleteByCut")).toEqual({
      digits: "",
      display: "",
      caret: 0,
    });
    expect(edit("5000", "12.345", null)).toEqual({
      digits: "12345",
      display: "12.345",
      caret: 6,
    });
  });
});

describe("currencyInput - caret mapping", () => {
  it("counts digits before an offset", () => {
    expect(countDigitsBefore("5.000", 0)).toBe(0);
    expect(countDigitsBefore("5.000", 1)).toBe(1);
    expect(countDigitsBefore("5.000", 2)).toBe(1);
    expect(countDigitsBefore("5.000", 5)).toBe(4);
  });

  it("maps a digit index to the caret offset in the formatted string", () => {
    expect(caretOffsetForDigitIndex("5.000", 0)).toBe(0);
    expect(caretOffsetForDigitIndex("5.000", 1)).toBe(1);
    expect(caretOffsetForDigitIndex("5.000", 2)).toBe(3);
    expect(caretOffsetForDigitIndex("5.000", 4)).toBe(5);
    expect(caretOffsetForDigitIndex("000", 0)).toBe(0);
  });
});
