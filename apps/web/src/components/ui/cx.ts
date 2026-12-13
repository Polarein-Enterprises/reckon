/** Join class names, skipping falsy values. No merging: later classes do not override earlier ones by magic. */
export function cx(...parts: Array<string | false | null | undefined | 0>): string {
  return parts.filter(Boolean).join(" ");
}
