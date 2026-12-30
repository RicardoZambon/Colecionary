import { Collection, GroupField, GroupNode, Item } from '../../../core/models';
import { fieldsFor, itemFields, pathOf } from '../../../core/utils/groups.util';
import { sectionById } from '../../../core/utils/sections.util';
import { editableTags } from '../../../core/utils/tags.util';

/**
 * How the spreadsheet spells things, shared by the export and the import.
 *
 * Both sides read this one file, so a spelling the export writes is one the
 * import understands. The import also uses it to see that a cell still says what
 * the item already says, and then it leaves the item alone.
 */

/** Combining marks, stripped after NFD so accents stop mattering. */
const COMBINING = /[̀-ͯ]/g;

/**
 * Cells that mean "nothing here".
 *
 * The em dash leads because it is what the table prints for an absent value,
 * and the single most likely way for this format to be produced is a copy of
 * that table.
 */
const BLANK_WORDS = ['—', '–', '-', 'n/a', 'na', 'null'];

/**
 * Case-, accent- and trailing-punctuation-insensitive. `Exemp.` and
 * `exemplares` are the same header; so are `Seção` and `secao`, which is what a
 * file that lost its encoding on the way through a mail client looks like.
 */
export function normalize(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(COMBINING, '')
    .toLowerCase()
    .replace(/[.\s]+$/g, '')
    .trim();
}

/** Whether a cell is one of the ways this format spells emptiness. */
export function isBlank(raw: string): boolean {
  const value = normalize(raw);
  return !value || BLANK_WORDS.includes(value);
}

/** Names compare the way a person reads them: trimmed, folded, accent-blind. */
export function nameKey(raw: string): string {
  return normalize(raw).replace(/\s+/g, ' ');
}

// --- paths -----------------------------------------------------------------

/**
 * Splits a path. A doubled `//` or `>>` is one literal character, so that a
 * group called `AC/DC` can be written, and created, as `AC//DC`.
 */
const PATH_TOKEN = /\/\/|>>|\s*(?:\/(?!\/)|>(?!>))\s*/g;

export interface PathSegment {
  /** Position in the cell, so that neighbours can be rejoined verbatim. */
  start: number;
  end: number;
  /** The name it spells, with doubled characters read as one. */
  name: string;
}

export interface GroupPath {
  segments: PathSegment[];
  /**
   * The cell began with a separator: a full path from the top of the
   * collection, every name exactly as written. It is how the export names a
   * group that a shorter spelling could confuse with another.
   */
  exact: boolean;
}

export function readPath(raw: string): GroupPath {
  const segments: PathSegment[] = [];
  let start = 0;
  let exact = false;
  const push = (end: number) => {
    if (end > start) {
      segments.push({ start, end, name: raw.slice(start, end).replace(/\/\/|>>/g, m => m[0]) });
    }
  };
  for (const match of raw.matchAll(PATH_TOKEN)) {
    if (match[0] === '//' || match[0] === '>>') continue;
    if (match.index === 0) exact = true;
    push(match.index);
    start = match.index + match[0].length;
  }
  push(raw.length);
  return { segments, exact };
}

/** The `Grupo` cell for a group, or `''` for an item in no group. */
export function groupCell(groups: readonly GroupNode[], id: string): string {
  const tree = [...groups];
  const path = pathOf(tree, id);
  if (!path.length) return '';

  const names = path.map(node => node.name.trim().replace(/[/>]/g, c => c + c));
  const cell = names.join(' / ');
  return isMistakable(tree, path, names) ? `/ ${cell}` : cell;
}

/** Whether the short spelling could reach, or create, some other group. */
function isMistakable(
  groups: readonly GroupNode[],
  path: readonly GroupNode[],
  names: readonly string[],
): boolean {
  const target = path[path.length - 1];
  const keys = new Set(groups.map(g => nameKey(g.name)));

  // A dash means "no group", and a name of dots has nothing left to compare.
  if (path.some(node => isBlank(node.name))) return true;
  // On its own, a name is looked for in the whole tree.
  if (path.length === 1 && groups.some(g => g !== target && nameKey(g.name) === nameKey(target.name))) {
    return true;
  }
  // Two brothers that differ only by case or accent.
  if (
    path.some(node =>
      groups.some(
        g =>
          g.id !== node.id &&
          (g.parentId ?? null) === (node.parentId ?? null) &&
          nameKey(g.name) === nameKey(node.name),
      ),
    )
  ) {
    return true;
  }
  // Part of the cell, read as one name, is the name of another group.
  return names.some((name, i) => {
    if (name !== path[i].name.trim() && keys.has(nameKey(name))) return true;
    return names.some((_, j) => j > i && keys.has(nameKey(names.slice(i, j + 1).join(' / '))));
  });
}

// --- other cells -----------------------------------------------------------

export function sectionCell(collection: Collection, item: Item): string {
  const section = sectionById([...collection.sections], item.sectionId);
  return section && section.groupId === item.groupId ? section.name.trim() : '';
}

/** A tag that holds a separator is quoted, or it would come back as two. */
export function tagsCell(item: Item): string {
  return editableTags(item.tags)
    .map(tag => (/[,;|"]/.test(tag) ? `"${tag.replace(/"/g, '""')}"` : tag))
    .join(', ');
}

/** Tags as a person writes a list of them: commas, semicolons or pipes. */
export function readTags(raw: string): string[] {
  return [...raw.matchAll(/\s*"((?:[^"]|"")*)"\s*(?=[,;|]|$)|[^,;|]+/g)]
    .map(match => (match[1] === undefined ? match[0] : match[1].replace(/""/g, '"')).trim())
    .filter(Boolean);
}

/**
 * An item's value for a custom column, as the screen shows it.
 *
 * A value whose field the item's group does not declare is dormant (rule 22).
 * Writing it would make the import declare the field there.
 */
export function fieldCell(collection: Collection, item: Item, name: string): string {
  const declared = itemFields(fieldsFor(collection, item.groupId)).some(f => f.name === name);
  return declared ? (item.custom.find(entry => entry.key === name)?.value.trim() ?? '') : '';
}

/** Every item-scoped field declared anywhere, the collection's own first. */
export function fieldNames(collection: Collection): string[] {
  const all: GroupField[] = [
    ...collection.fields,
    ...collection.groups.flatMap(group => group.fields),
  ];
  return [...new Set(itemFields(all).map(field => field.name))];
}

/**
 * `Campo: Estado` — a custom field whose own name would read as another column.
 * Both languages are read, whichever one the screen is in.
 */
const FIELD_PREFIX = /^\s*(?:campo|field)\s*:\s*([\s\S]+)$/i;

export function explicitField(header: string): string | null {
  return FIELD_PREFIX.exec(header)?.[1].trim() || null;
}
