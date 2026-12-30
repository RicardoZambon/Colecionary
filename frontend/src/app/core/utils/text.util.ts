/** Combining accents, U+0300 to U+036F, which NFD splits off their letters. */
const ACCENTS = /[\u0300-\u036f]/g;

/**
 * Text as a search compares it: lower case and without accents.
 *
 * People type "pokemon" and "colecao" on a phone. Both sides of a comparison
 * have to go through here, or an accent that was typed would match nothing.
 */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(ACCENTS, '').toLowerCase();
}
