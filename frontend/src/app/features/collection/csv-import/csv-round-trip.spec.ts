import { describe, expect, it } from 'vitest';

import { en } from '../../../core/i18n/messages/en';
import { ptBR } from '../../../core/i18n/messages/pt-BR';
import {
  CONDITIONS,
  Collection,
  GroupField,
  GroupNode,
  Item,
  Section,
} from '../../../core/models';
import { newCopy, syncWantedTag } from '../../../core/utils/copies.util';
import { guardCell, parseCsv, unguardCell } from '../../../core/utils/csv.util';
import { fieldsFor, itemFields, pathOf } from '../../../core/utils/groups.util';
import { withTagAdded } from '../../../core/utils/tags.util';
import { exportItems } from './csv-export';
import { applyCsvImport, planCsvImport } from './csv-import';

/**
 * Properties, not examples: hundreds of generated collections, each built from
 * the strings most likely to break a spreadsheet. The seed is in every test
 * name, so a failure can be run again on its own.
 */
const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

type Random = () => number;

/** mulberry32: small, and the same on every machine. */
function random(seed: number): Random {
  let a = seed * 0x9e3779b1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  'Pokémon', 'Ação', 'AC/DC', 'Rock / Pop', 'A > B', '/', '//', '>>', ';', ',', '"', '""', "'",
  '\n', '\r\n', '\t', '=1+1', '+55', '-3', '@x', '＝2', "'=1", '—', '-', 'na', '1.234,56', '×2',
  'Ouro', 'ouro', 'Óuro', 'Prata', 'Quero', 'Nome', 'Valor', 'Campo: X', ' ', '.', '|', '日本', '🎴', 'x',
];

const int = (r: Random, max: number) => Math.floor(r() * max);
const pick = <T>(r: Random, from: readonly T[]): T => from[int(r, from.length)];
const many = <T>(r: Random, max: number, make: (i: number) => T): T[] =>
  Array.from({ length: int(r, max + 1) }, (_, i) => make(i));

/** Never blank, and trimmed: the forms trim names before they save them. */
function text(r: Random): string {
  const out = Array.from({ length: 1 + int(r, 3) }, () => pick(r, PIECES)).join('').trim();
  return out || 'x';
}

const uniqueBy = <T>(all: T[], key: (value: T) => string) => [
  ...new Map(all.map(value => [key(value), value])).values(),
];

function makeFields(r: Random): GroupField[] {
  const fields = many(r, 2, () => ({
    name: text(r),
    type: 'text' as const,
    scope: r() < 0.2 ? ('copy' as const) : ('item' as const),
  }));
  return uniqueBy(fields, field => field.name);
}

function makeCollection(seed: number): Collection {
  const r = random(seed);
  const groups: GroupNode[] = [];
  const size = int(r, 8);
  for (let i = 0; i < size; i++) {
    const parentId = groups.length && r() < 0.6 ? pick(r, groups).id : null;
    groups.push({ id: `g${i}`, name: text(r), parentId, fields: makeFields(r), sort: null, target: null });
  }
  const sections: Section[] = groups.length
    ? many(r, 4, i => ({ id: `s${i}`, groupId: pick(r, groups).id, name: text(r), target: null }))
    : [];
  const fields = makeFields(r);
  const allNames = [...fields, ...groups.flatMap(g => g.fields)].map(f => f.name);

  const items: Item[] = many(r, 8, i => {
    const groupId = groups.length && r() < 0.8 ? pick(r, groups).id : '';
    const own = sections.filter(s => s.groupId === groupId);
    let tags: readonly string[] = [];
    for (const tag of many(r, 3, () => text(r))) tags = withTagAdded(tags, tag);
    return syncWantedTag({
      id: `i${i}`,
      name: text(r),
      description: r() < 0.5 ? '' : text(r),
      year: int(r, 3001),
      value: r() < 0.3 ? 0 : int(r, 1e9) / 100,
      groupId,
      sectionId: own.length && r() < 0.5 ? pick(r, own).id : '',
      tags: [...tags],
      img: '',
      custom: uniqueBy(
        many(r, 3, () => ({ key: allNames.length ? pick(r, allNames) : 'x', value: text(r) })),
        entry => entry.key,
      ),
      copies: many(r, 4, () => ({
        ...newCopy(),
        condition: pick(r, CONDITIONS),
        price: int(r, 1000),
        notes: text(r),
      })),
      photoIds: many(r, 2, n => `p${n}`),
    });
  });

  return { id: 'c', name: 'C', description: '', fields, groups, sections, items, members: [], linkShare: false };
}

const LANGUAGES = [
  { t: (key: keyof typeof en) => ptBR[key], decimal: ',' },
  { t: (key: keyof typeof en) => en[key], decimal: '.' },
];
const exported = (collection: Collection, seed: number) =>
  exportItems(collection, LANGUAGES[seed % 2]);

function imported(csv: string, into: Collection) {
  const plan = planCsvImport(csv, into, { scopeId: '', duplicates: 'update' }, 'C');
  return { plan, result: applyCsvImport(into, plan) };
}

describe('export, then import into the same collection', () => {
  it.each(SEEDS)('changes nothing at all (seed %i)', seed => {
    const before = makeCollection(seed);
    const { plan, result } = imported(exported(before, seed), before);

    // The one thing it may say: a field that is per copy elsewhere (rule 21).
    expect(plan.issues.filter(i => i.key !== 'csvImport.error.copyScopedColumn')).toEqual([]);
    expect(plan.created).toBe(0);
    expect(result).toEqual(before);
  });
});

describe('export, then import into an empty collection', () => {
  /** What a row can carry. Photos, sections and a copy's own data stay behind. */
  const carried = (collection: Collection) =>
    collection.items.map(item => ({
      name: item.name,
      path: pathOf(collection.groups, item.groupId).map(g => g.name),
      year: item.year,
      value: item.value,
      description: item.description,
      tags: item.tags,
      conditions: item.copies.map(copy => copy.condition),
      custom: [...item.custom].sort((a, b) => (a.key < b.key ? -1 : 1)),
    }));
  const namesFor = (collection: Collection, item: Item) =>
    itemFields(fieldsFor(collection, item.groupId)).map(f => f.name);

  it.each(SEEDS)('brings back every item with what a row can carry (seed %i)', seed => {
    const before = makeCollection(seed);
    // A value whose field the group does not declare is not on screen either.
    const shown: Collection = {
      ...before,
      items: before.items.map(item => ({
        ...item,
        custom: item.custom.filter(entry => namesFor(before, item).includes(entry.key)),
      })),
    };
    const empty: Collection = { ...before, fields: [], groups: [], sections: [], items: [] };

    const { plan, result } = imported(exported(before, seed), empty);

    expect(plan.issues).toEqual([]);
    expect(carried(result)).toEqual(carried(shown));
    // And no group is given a field that was never its own. Two brothers with
    // one and the same name do come back as a single group, so they share.
    const brothers = before.groups.map(g => JSON.stringify([g.parentId, g.name]));
    if (new Set(brothers).size < brothers.length) return;
    result.items.forEach((item, i) => {
      const own = fieldsFor(before, before.items[i].groupId).map(f => f.name);
      expect(namesFor(result, item).filter(name => !own.includes(name))).toEqual([]);
    });
  });
});

describe('cells a spreadsheet would run', () => {
  /** What a sheet sees, whichever separator it was set up to split on. */
  const starts = /^[\s"']*/;

  it.each(SEEDS)('are never written as they are (seed %i)', seed => {
    const csv = exported(makeCollection(seed), seed);
    for (const { cells } of parseCsv(csv)) {
      for (const cell of cells) {
        for (const part of cell.split(/[,;\t\r\n]/)) {
          const lead = starts.exec(part)![0];
          if (/[=+\-@＝＋－＠]/.test(part[lead.length] ?? '')) expect(lead).toMatch(/'$/);
        }
        expect(guardCell(unguardCell(cell))).toBe(cell);
      }
    }
  });

  it('leaves ordinary text and numbers alone', () => {
    for (const cell of ['Pokémon', '1.234,56', 'Rock / AC//DC', "Marvin's", '']) {
      expect(guardCell(cell)).toBe(cell);
    }
  });
});

describe('a file that was edited between the export and the import', () => {
  const base = (): Collection => {
    const copies = [{ ...newCopy(), price: 90, notes: 'selado' }];
    const item = (id: string, name: string): Item => ({
      id, name, description: '', year: 2000, value: 10, groupId: 'g', sectionId: '',
      tags: [], img: '', custom: [], copies, photoIds: ['p'],
    });
    return {
      ...makeCollection(1),
      fields: [],
      sections: [],
      groups: [{ id: 'g', name: 'AC/DC', parentId: null, fields: [], sort: null, target: null }],
      items: [item('a', 'Live'), item('b', 'Live')],
    };
  };
  const edit = (change: (lines: string[]) => string[]) => {
    const [head, ...rows] = exportItems(base(), LANGUAGES[0]).split('\r\n');
    return imported([head, ...change(rows)].join('\r\n'), base()).result;
  };

  it('renames an item instead of creating another, and keeps its photos and price', () => {
    const { items } = edit(([a, b]) => [a.replace('Live', 'Live at River Plate'), b]);
    expect(items.map(i => i.name)).toEqual(['Live at River Plate', 'Live']);
    expect(items[0]).toMatchObject({ id: 'a', photoIds: ['p'], copies: [{ price: 90 }] });
  });

  it('moves an item to another group', () => {
    const { items, groups } = edit(([a, b]) => [a.replace('AC//DC', 'Rock'), b]);
    expect(groups.find(g => g.id === items[0].groupId)?.name).toBe('Rock');
    expect(items[1].groupId).toBe('g');
  });

  it('reads a row that was copied and renamed as a new item', () => {
    const { items } = edit(([a, b]) => [a, a.replace('Live', 'Powerage'), b]);
    expect(items.map(i => i.name)).toEqual(['Live', 'Live', 'Powerage']);
  });
});
