// What a terminal draws as nothing and the model would still read: control,
// format, private-use, unassigned and lone-surrogate characters, everything
// Unicode marks as ignorable by default (variation selectors, fillers, tags),
// and the blank Braille cell. Tab and newline are kept.
const HIDDEN =
  /(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/gu
const LINE_BREAK = /\r\n?|[\u000b\u000c\u2028\u2029]/g

// Text as the person is shown it and as the model reads it: the same.
export function visible(text: string): string {
  return text.replace(LINE_BREAK, '\n').replace(HIDDEN, '')
}

// Sixteen hex digits no text read before it was made can hold.
export function newMark(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))

  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
