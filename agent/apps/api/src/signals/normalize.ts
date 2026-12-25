/**
 * Lower-case text with one spelling for numbers, dashes and spaces. Line breaks are kept.
 * Prices are not interpreted here, only made readable.
 */
export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060\ufe0f\u20e3]/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\r\n?/g, '\n')
    .toLowerCase()
    .replace(/(?<![\d.,])(\d{1,3}(?:,\d{3})+)(?![\d,])/g, (n) => n.replaceAll(',', '')) // 4,320.50
    .replace(/(?<![\d.,])([01]),(\d{4,5})(?!\d)/g, '$1.$2') // 1,0850
    .replace(/(?<![\w.])(\d{1,3}(?:\.\d+)?)k\b/g, (_, n: string) => String(Math.round(Number(n) * 1000 * 100) / 100)) // 98.5k
    .replace(/[*_`~]/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .trim();
}

/** Every number written in the text. Used to check that no reader invented a price. */
export function numbersIn(text: string): Set<number> {
  return new Set([...normalize(text).matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])));
}

/** The rules only know English trading words, so text in another script cannot be fully understood by them. */
export const hasOtherScript = (text: string): boolean => /(?:(?!\p{Script=Latin})\p{L}[\p{M}]*){2}/u.test(normalize(text));
