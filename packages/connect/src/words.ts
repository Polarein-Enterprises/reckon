/** Plain words for dates, counts and chances. Every number passed in comes from the engine or is an exact count. */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function dateWords(d: string | null | undefined): string {
  if (!d) return "no date";
  return `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
}
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** "0 of 1 task is", "1 of 5 tasks is", "2 of 5 tasks are": the noun follows the whole, the verb the part. */
export const partOf = (n: number, all: number, noun: string, one: string, many: string): string => `${n} of ${count(all, noun)} ${n === 1 || all === 1 ? one : many}`;
export const days = (n: number): string => count(n, "working day");
/** Whole numbers stay whole: 250 hundredths -> "2.5". */
export function hundredthsText(c: number): string {
  const whole = Math.floor(Math.abs(c) / 100);
  const part = Math.abs(c) % 100;
  return `${c < 0 ? "-" : ""}${whole}${part ? `.${String(part).padStart(2, "0").replace(/0$/, "")}` : ""}`;
}
/** A chance as dots out of 20, the same picture the chart shows: no percentages. */
export function chanceWords(k: number): string {
  if (k <= 0) return "Less than 1 chance in 20";
  if (k >= 20) return "More than 19 chances in 20";
  return `About ${count(k, "chance")} in 20`;
}
