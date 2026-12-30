import { describe, expect, it } from 'vitest';

import { Collection, GroupNode, Item, Section } from '../../../core/models';
import { newCopy } from '../../../core/utils/copies.util';
import {
  CsvImportOptions,
  MAX_COPIES_PER_ROW,
  MAX_IMPORT_ROWS,
  applyCsvImport,
  planCsvImport,
  resolveColumns,
} from './csv-import';

const ROOT = 'Cavaleiros';

function group(id: string, name: string, parentId: string | null = null): GroupNode {
  return { id, name, parentId, fields: [], sort: null, target: null };
}

function item(id: string, name: string, groupId: string, over: Partial<Item> = {}): Item {
  return {
    id,
    name,
    description: '',
    year: 2006,
    value: 0,
    groupId,
    sectionId: '',
    tags: [],
    img: '',
    custom: [],
    copies: [],
    photoIds: [],
    ...over,
  };
}

function collection(over: Partial<Collection> = {}): Collection {
  return {
    id: 'c1',
    name: ROOT,
    description: '',
    fields: [],
    groups: [],
    sections: [],
    items: [],
    members: [],
    linkShare: false,
    ...over,
  };
}

function plan(text: string, coll = collection(), options: Partial<CsvImportOptions> = {}) {
  return planCsvImport(text, coll, { scopeId: '', duplicates: 'skip', ...options }, ROOT);
}

describe('resolveColumns', () => {
  it('recognises the table’s own headings, in either language', () => {
    expect(
      resolveColumns(['Nome', 'Grupo', 'Ano', 'Exemp.', 'Estado', 'Valor']).map(c => c.role),
    ).toEqual(['name', 'group', 'year', 'copies', 'condition', 'value']);
    expect(
      resolveColumns(['Name', 'Group', 'Year', 'Copies', 'Cond', 'Value']).map(c => c.role),
    ).toEqual(['name', 'group', 'year', 'copies', 'condition', 'value']);
  });

  it('is blind to case, accents and a trailing dot', () => {
    expect(resolveColumns(['NOME', 'seção', 'exemp']).map(c => c.role)).toEqual([
      'name',
      'section',
      'copies',
    ]);
  });

  it('treats anything else as a custom field, keeping the typed spelling', () => {
    const [column] = resolveColumns(['Nº de catálogo']);
    expect(column.role).toBe('field');
    expect(column.field).toBe('Nº de catálogo');
  });

  it('ignores a repeated header rather than refusing the file', () => {
    expect(resolveColumns(['Nome', 'Valor', 'Valor']).map(c => c.role)).toEqual([
      'name',
      'value',
      'ignored',
    ]);
  });

  it('ignores an empty header cell', () => {
    expect(resolveColumns(['Nome', '  ']).map(c => c.role)).toEqual(['name', 'ignored']);
  });
});

describe('planCsvImport — the file from the ask', () => {
  const csv = [
    'Nome;Grupo;Ano;Exemp.;Estado;Valor',
    'Seiya Pegaso;Cavaleiros de Bronze (V1);2006;0;Quero;—',
    'Shiryu Dragon;Cavaleiros de Bronze (V1);2006;0;Quero;—',
    'Mu Aries;Cavaleiros de Ouro;2006;0;Quero;—',
    'Aldebaran Tauro;Cavaleiros de Ouro;2006;0;Quero;—',
  ].join('\n');

  it('creates every row and the two groups they name', () => {
    const result = plan(csv);
    expect(result.created).toBe(4);
    expect(result.issues).toEqual([]);
    expect(result.newGroups.map(g => g.name)).toEqual([
      'Cavaleiros de Bronze (V1)',
      'Cavaleiros de Ouro',
    ]);
  });

  it('reads "Quero" as a wantlist row and the dash as no value', () => {
    const [first] = plan(csv).rows;
    expect(first.item.copies).toEqual([]);
    expect(first.item.value).toBe(0);
    expect(first.item.year).toBe(2006);
    expect(first.item.tags).toContain('wanted');
  });

  it('files the two rows of one group into the same created group', () => {
    const result = plan(csv);
    const gold = result.rows.filter(row => row.item.name.endsWith('Aries') || row.item.name.endsWith('Tauro'));
    expect(new Set(gold.map(row => row.item.groupId)).size).toBe(1);
    expect(gold[0].groupPath).toBe('Cavaleiros de Ouro');
  });

  it('applies to a collection that then holds exactly those items and groups', () => {
    const before = collection();
    const after = applyCsvImport(before, plan(csv, before));
    expect(after.items).toHaveLength(4);
    expect(after.groups).toHaveLength(2);
    expect(before.items).toHaveLength(0);
    expect(before.groups).toHaveLength(0);
  });
});

describe('planCsvImport — columns', () => {
  it('refuses a file with no name column, and says so once', () => {
    const result = plan('Grupo;Ano\nOuro;2006');
    expect(result.rows).toEqual([]);
    expect(result.issues).toEqual([{ line: 1, key: 'csvImport.error.noNameColumn' }]);
  });

  it('accepts a file of nothing but names', () => {
    const result = plan('Nome\nSeiya\nShiryu');
    expect(result.created).toBe(2);
    expect(result.rows[0].item.groupId).toBe('');
  });

  it('leaves an unnamed row out of the plan and reports its line', () => {
    const result = plan('Nome;Ano\nSeiya;2006\n;2006\nShiryu;2006');
    expect(result.created).toBe(2);
    expect(result.issues).toEqual([{ line: 3, key: 'csvImport.error.noName' }]);
  });

  it('defaults a missing year to this year, as the item form does', () => {
    const [row] = plan('Nome\nSeiya').rows;
    expect(row.item.year).toBe(new Date().getFullYear());
  });

  it('leaves the year alone when the cell is blank, rather than writing a zero', () => {
    const [row] = plan('Nome;Ano\nSeiya;—').rows;
    expect(row.item.year).toBe(new Date().getFullYear());
  });

  it('reads an amount in either locale, symbol and all', () => {
    const rows = plan('Nome;Valor\nA;R$ 1.234,57\nB;$1,234.57\nC;120').rows;
    expect(rows.map(row => row.item.value)).toEqual([1234.57, 1234.57, 120]);
  });

  it('reads tags through the shared rules and drops duplicates', () => {
    const [row] = plan('Nome;Tags\nSeiya;raro, japão , raro').rows;
    expect(row.item.tags.filter(tag => tag !== 'wanted')).toEqual(['raro', 'japão']);
  });

  it('carries a description when the file has one', () => {
    const [row] = plan('Nome;Descrição\nSeiya;Caixa lacrada').rows;
    expect(row.item.description).toBe('Caixa lacrada');
  });
});

describe('planCsvImport — copies and condition', () => {
  it('turns a count into that many copies of the stated condition', () => {
    const [row] = plan('Nome;Exemp.;Estado\nSeiya;3;Perfeito').rows;
    expect(row.item.copies).toHaveLength(3);
    expect(row.item.copies.every(copy => copy.condition === 'Mint')).toBe(true);
    expect(row.item.tags).not.toContain('wanted');
  });

  it('reads the count the badge itself prints', () => {
    const [row] = plan('Nome;Estado\nSeiya;Perfeito ×2').rows;
    expect(row.item.copies).toHaveLength(2);
    expect(row.item.copies[0].condition).toBe('Mint');
  });

  it('lets an explicit count win over the badge’s', () => {
    const [row] = plan('Nome;Exemp.;Estado\nSeiya;5;Perfeito ×2').rows;
    expect(row.item.copies).toHaveLength(5);
  });

  it('reads a bare condition as one copy', () => {
    const [row] = plan('Nome;Estado\nSeiya;Bom').rows;
    expect(row.item.copies).toHaveLength(1);
    expect(row.item.copies[0].condition).toBe('Good');
  });

  it('reports a condition it has no meaning for instead of guessing', () => {
    const result = plan('Nome;Estado\nSeiya;Amassadinho');
    expect(result.rows).toEqual([]);
    expect(result.issues).toEqual([
      { line: 2, key: 'csvImport.error.condition', params: { value: 'Amassadinho' } },
    ]);
  });

  it('reports an unreadable count', () => {
    const result = plan('Nome;Exemp.\nSeiya;dois');
    expect(result.issues).toEqual([
      { line: 2, key: 'csvImport.error.copies', params: { value: 'dois' } },
    ]);
  });

  it('refuses a count that would invent a shelf of objects', () => {
    const result = plan(`Nome;Exemp.\nSeiya;${MAX_COPIES_PER_ROW + 1}`);
    expect(result.rows).toEqual([]);
    expect(result.issues[0].key).toBe('csvImport.error.tooManyCopies');
  });

  it('leaves copies untouched when neither column is present', () => {
    const before = collection({ items: [item('i1', 'Seiya', '', { copies: [] })] });
    const [row] = plan('Nome;Ano\nSeiya;2010', before, { duplicates: 'update' }).rows;
    expect(row.item.copies).toEqual([]);
    expect(row.item.year).toBe(2010);
  });

  // Silence is not zero. A partial file carrying the columns but not the values
  // used to empty the shelf on every row it touched, and a copy is where the
  // price paid, the acquisition date and the notes live — none of which the
  // file that erased them ever mentioned.
  it('leaves copies untouched when the columns are there but the cells are empty', () => {
    const owned = [
      { ...newCopy(), id: 'k1', condition: 'Mint' as const, price: 520, notes: 'lacrado' },
    ];
    const before = collection({ items: [item('i1', 'Seiya', '', { copies: owned })] });
    const [row] = plan('Nome;Exemp.;Estado;Ano\nSeiya;;;2010', before, {
      duplicates: 'update',
    }).rows;
    expect(row.item.copies).toEqual(owned);
    expect(row.item.year).toBe(2010);
  });

  it('still empties the shelf when the file says zero', () => {
    const before = collection({
      items: [item('i1', 'Seiya', '', { copies: [{ ...newCopy(), id: 'k1', price: 520 }] })],
    });
    const [row] = plan('Nome;Exemp.\nSeiya;0', before, { duplicates: 'update' }).rows;
    expect(row.item.copies).toEqual([]);
  });

  it('still empties the shelf when the file says the item is wanted', () => {
    const before = collection({
      items: [item('i1', 'Seiya', '', { copies: [{ ...newCopy(), id: 'k1', price: 520 }] })],
    });
    const [row] = plan('Nome;Estado\nSeiya;Quero', before, { duplicates: 'update' }).rows;
    expect(row.item.copies).toEqual([]);
  });

  it('creates a wantlist item from empty cells, as it always did', () => {
    const [row] = plan('Nome;Exemp.;Estado\nSeiya;;').rows;
    expect(row.outcome).toBe('create');
    expect(row.item.copies).toEqual([]);
  });
});

describe('planCsvImport — groups', () => {
  const groups = [group('g1', 'Ouro'), group('g2', 'Bronze'), group('g3', 'V1', 'g2')];

  it('matches an existing group by name, wherever it sits in the tree', () => {
    const [row] = plan('Nome;Grupo\nSeiya;v1', collection({ groups })).rows;
    expect(row.item.groupId).toBe('g3');
    expect(row.newGroup).toBe(false);
  });

  it('walks a path and creates only the missing links', () => {
    const result = plan('Nome;Grupo\nSeiya;Bronze / V2', collection({ groups }));
    expect(result.newGroups).toHaveLength(1);
    expect(result.newGroups[0].parentId).toBe('g2');
    expect(result.rows[0].groupPath).toBe('Bronze / V2');
  });

  it('refuses to guess between two groups of the same name', () => {
    const ambiguous = [group('g1', 'Série 1'), group('g2', 'Prata'), group('g3', 'Série 1', 'g2')];
    const result = plan('Nome;Grupo\nSeiya;Série 1', collection({ groups: ambiguous }));
    expect(result.rows).toEqual([]);
    expect(result.issues).toEqual([
      { line: 2, key: 'csvImport.error.ambiguousGroup', params: { name: 'Série 1' } },
    ]);
  });

  it('resolves relative to the open group, so a blank cell means that group', () => {
    const result = plan('Nome;Grupo\nSeiya;\nShiryu;V1', collection({ groups }), {
      scopeId: 'g2',
    });
    expect(result.rows[0].item.groupId).toBe('g2');
    expect(result.rows[1].item.groupId).toBe('g3');
    expect(result.newGroups).toEqual([]);
  });

  it('creates a new group under the open one, not at the root', () => {
    const result = plan('Nome;Grupo\nSeiya;V2', collection({ groups }), { scopeId: 'g2' });
    expect(result.newGroups[0].parentId).toBe('g2');
  });

  it('spells an unfiled destination with the collection’s own name', () => {
    expect(plan('Nome\nSeiya').rows[0].groupPath).toBe(ROOT);
  });

  it('reads the open group’s own name as the open group, not as a twin inside it', () => {
    // The gesture this exists for: standing in Bronze, pasting the table you are
    // looking at, whose Grupo column says Bronze on every row.
    const result = plan('Nome;Grupo\nSeiya;Bronze', collection({ groups }), { scopeId: 'g2' });
    expect(result.rows[0].item.groupId).toBe('g2');
    expect(result.newGroups).toEqual([]);
  });

  it('lets the open group win over a descendant that shares its name', () => {
    const twins = [group('g1', 'Ouro'), group('g2', 'Ouro', 'g1')];
    const result = plan('Nome;Grupo\nSeiya;Ouro', collection({ groups: twins }), { scopeId: 'g1' });
    expect(result.rows[0].item.groupId).toBe('g1');
    expect(result.issues).toEqual([]);
  });

  it('separates the twins by path when the import runs from the level above', () => {
    const twins = [group('g1', 'Ouro'), group('g2', 'Ouro', 'g1')];
    const result = plan('Nome;Grupo\nSeiya;Ouro / Ouro', collection({ groups: twins }));
    expect(result.rows[0].item.groupId).toBe('g2');
    expect(result.newGroups).toEqual([]);
  });
});

describe('planCsvImport — duplicates', () => {
  const before = collection({
    groups: [group('g1', 'Ouro')],
    items: [item('i1', 'Mu Aries', 'g1', { value: 90, copies: [] })],
  });

  it('skips a name already in that group, and counts it', () => {
    const result = plan('Nome;Grupo;Valor\nMu Aries;Ouro;120', before);
    expect(result.skipped).toBe(1);
    expect(result.created).toBe(0);
    expect(applyCsvImport(before, result).items[0].value).toBe(90);
  });

  it('updates in place when asked, keeping the item’s id and position', () => {
    const result = plan('Nome;Grupo;Valor\nMu Aries;Ouro;120', before, { duplicates: 'update' });
    expect(result.updated).toBe(1);
    const after = applyCsvImport(before, result);
    expect(after.items).toHaveLength(1);
    expect(after.items[0].id).toBe('i1');
    expect(after.items[0].value).toBe(120);
  });

  it('keeps what an updating file does not mention', () => {
    const rich = collection({
      groups: [group('g1', 'Ouro')],
      items: [
        item('i1', 'Mu Aries', 'g1', {
          description: 'comprado em 2019',
          custom: [{ key: 'Nº', value: '07' }],
          photoIds: ['p1'],
        }),
      ],
    });
    const result = plan('Nome;Grupo;Valor\nMu Aries;Ouro;120', rich, { duplicates: 'update' });
    const [row] = result.rows;
    expect(row.item.description).toBe('comprado em 2019');
    expect(row.item.custom).toEqual([{ key: 'Nº', value: '07' }]);
    expect(row.item.photoIds).toEqual(['p1']);
  });

  it('reuses a copy rather than rebuilding it, so its price survives', () => {
    const owned = collection({
      groups: [group('g1', 'Ouro')],
      items: [
        item('i1', 'Mu Aries', 'g1', {
          copies: [
            {
              id: 'cp1',
              condition: 'Good',
              price: 45,
              value: null,
              acquiredOn: '2019-04-01',
              status: 'Keep',
              notes: 'da feira',
              custom: [],
            },
          ],
        }),
      ],
    });
    const [row] = plan('Nome;Grupo;Exemp.;Estado\nMu Aries;Ouro;2;Perfeito', owned, {
      duplicates: 'update',
    }).rows;
    expect(row.item.copies).toHaveLength(2);
    expect(row.item.copies[0].id).toBe('cp1');
    expect(row.item.copies[0].price).toBe(45);
    expect(row.item.copies[0].notes).toBe('da feira');
    expect(row.item.copies[0].condition).toBe('Mint');
  });

  it('treats a name repeated inside one file as a duplicate of the first row', () => {
    const result = plan('Nome;Grupo\nMu Aries;Prata\nMu Aries;Prata');
    expect(result.created).toBe(1);
    expect(result.skipped).toBe(1);
  });

  it('does not confuse the same name in two different groups', () => {
    const result = plan('Nome;Grupo\nMu Aries;Prata\nMu Aries;Bronze');
    expect(result.created).toBe(2);
    expect(result.skipped).toBe(0);
  });
});

describe('planCsvImport — custom fields', () => {
  it('carries an unrecognised column onto the item and declares it', () => {
    const result = plan('Nome;Grupo;Nº\nSeiya;Bronze;01');
    expect(result.rows[0].item.custom).toEqual([{ key: 'Nº', value: '01' }]);
    expect(result.newFields).toHaveLength(1);
    expect(result.newFields[0].field).toEqual({ name: 'Nº', type: 'number', scope: 'item' });
  });

  it('treats a field the collection declares as already declared everywhere', () => {
    // Declared for the whole collection, so there is nothing to add and no
    // group grows a copy of it — including groups the file never mentions.
    const coll = collection({
      groups: [group('g1', 'Bronze')],
      fields: [{ name: 'Nº', type: 'text', scope: 'item' }],
    });
    const result = plan('Nome;Grupo;Nº\nSeiya;Bronze;01', coll);
    expect(result.newFields).toEqual([]);
    expect(result.rows[0].item.custom).toEqual([{ key: 'Nº', value: '01' }]);
  });

  it('refuses a column naming a field somebody declared per copy', () => {
    // The table has one row per item, so it carries one value where that field
    // has one per exemplar. Writing it to `item.custom` would not be a near
    // miss: it would file data under a name only the copies editor reads.
    const coll = collection({
      groups: [group('g1', 'Bronze')],
      fields: [{ name: 'Lacre', type: 'text', scope: 'copy' }],
    });
    const result = plan('Nome;Grupo;Lacre\nSeiya;Bronze;82736411', coll);

    expect(result.rows[0].item.custom).toEqual([]);
    expect(result.newFields).toEqual([]);
    // One issue, on the header line: the column is wrong for every row at once.
    expect(result.issues).toEqual([
      { line: 1, key: 'csvImport.error.copyScopedColumn', params: { name: 'Lacre' } },
    ]);
    // And the rest of the file still imports, as every other issue does.
    expect(result.rows).toHaveLength(1);
    expect(result.created).toBe(1);
  });

  it('declares once on the open group rather than on every destination', () => {
    const groups = [group('g1', 'Bronze'), group('g2', 'V1', 'g1'), group('g3', 'V2', 'g1')];
    const result = plan('Nome;Grupo;Nº\nA;V1;01\nB;V2;02', collection({ groups }), {
      scopeId: 'g1',
    });
    expect(result.newFields).toEqual([
      { groupId: 'g1', field: { name: 'Nº', type: 'number', scope: 'item' } },
    ]);
  });

  it('does not redeclare a field the group already inherits', () => {
    const parent = group('g1', 'Bronze');
    parent.fields = [{ name: 'Nº', type: 'text', scope: 'item' }];
    const result = plan('Nome;Grupo;Nº\nA;V1;01', collection({ groups: [parent, group('g2', 'V1', 'g1')] }));
    expect(result.newFields).toEqual([]);
  });

  it('reads a column of dates as dates and a mixed one as text', () => {
    expect(plan('Nome;Lançamento\nA;2006-04-01\nB;2007-05-02').newFields[0]).toBeUndefined();
    const scoped = plan('Nome;Grupo;Lançamento\nA;Bronze;2006-04-01\nB;Bronze;2007-05-02');
    expect(scoped.newFields[0].field.type).toBe('date');
    const mixed = plan('Nome;Grupo;Lançamento\nA;Bronze;2006-04-01\nB;Bronze;?');
    expect(mixed.newFields[0].field.type).toBe('text');
  });

  it('keeps a custom value the file does not mention on an update', () => {
    const before = collection({
      groups: [group('g1', 'Ouro')],
      items: [item('i1', 'Mu', 'g1', { custom: [{ key: 'Nº', value: '07' }, { key: 'Escala', value: '1/8' }] })],
    });
    const [row] = plan('Nome;Grupo;Nº\nMu;Ouro;08', before, { duplicates: 'update' }).rows;
    expect(row.item.custom).toEqual([
      { key: 'Nº', value: '08' },
      { key: 'Escala', value: '1/8' },
    ]);
  });
});

describe('planCsvImport — sections', () => {
  const sections: Section[] = [{ id: 's1', groupId: 'g1', name: 'Bronze', target: null }];
  const coll = collection({ groups: [group('g1', 'Ouro')], sections });

  it('matches an existing divider of that group by name', () => {
    const [row] = plan('Nome;Grupo;Seção\nMu;Ouro;bronze', coll).rows;
    expect(row.item.sectionId).toBe('s1');
  });

  it('reads a divider it does not know as no divider, never inventing one', () => {
    const [row] = plan('Nome;Grupo;Seção\nMu;Ouro;Prata', coll).rows;
    expect(row.item.sectionId).toBe('');
  });

  it('clears a divider left behind when an update moves the item’s group', () => {
    const moving = collection({
      groups: [group('g1', 'Ouro'), group('g2', 'Prata')],
      sections,
      items: [item('i1', 'Mu', 'g1', { sectionId: 's1' })],
    });
    const [row] = plan('Nome;Grupo\nMu;Prata', moving, { duplicates: 'update' }).rows;
    expect(row.item.groupId).toBe('g2');
    expect(row.item.sectionId).toBe('');
  });
});

describe('planCsvImport — a section named in the Grupo column', () => {
  const sections: Section[] = [
    { id: 's1', groupId: 'g1', name: 'Bronze', target: null },
    { id: 's2', groupId: 'g1', name: 'Ouro', target: null },
  ];
  const groups = [group('g1', 'Cavaleiros')];
  const coll = collection({ groups, sections });

  it('resolves the last level of a path to a divider rather than a new group', () => {
    const result = plan('Nome;Grupo\nMu;Cavaleiros / Bronze', coll);
    expect(result.newGroups).toEqual([]);
    expect(result.rows[0].item).toMatchObject({ groupId: 'g1', sectionId: 's1' });
  });

  it('resolves a bare divider name from inside the group that owns it', () => {
    const result = plan('Nome;Grupo\nMu;Bronze', coll, { scopeId: 'g1' });
    expect(result.newGroups).toEqual([]);
    expect(result.rows[0].item).toMatchObject({ groupId: 'g1', sectionId: 's1' });
  });

  // The reported defect, end to end: the file names the shelf the item is
  // already on, so it is the same item — not a second copy in a twin group.
  it('updates the item already on that shelf instead of duplicating it', () => {
    const stocked = collection({
      groups,
      sections,
      items: [item('i1', 'Mu', 'g1', { sectionId: 's1', year: 2006 })],
    });
    const result = plan(
      'Nome;Grupo;Ano\nMu;Cavaleiros / Bronze;2019',
      stocked,
      { duplicates: 'update' },
    );
    expect(result.newGroups).toEqual([]);
    expect(result.rows[0]).toMatchObject({ outcome: 'update', newGroup: false });
    expect(result.rows[0].item).toMatchObject({ id: 'i1', groupId: 'g1', sectionId: 's1' });
    const after = applyCsvImport(stocked, result);
    expect(after.items).toHaveLength(1);
    expect(after.items[0].year).toBe(2019);
  });

  it('lets a group of that name win, since the column is Grupo', () => {
    const both = collection({
      groups: [...groups, group('g2', 'Bronze', 'g1')],
      sections,
    });
    const [row] = plan('Nome;Grupo\nMu;Cavaleiros / Bronze', both).rows;
    expect(row.item).toMatchObject({ groupId: 'g2', sectionId: '' });
  });

  it('never reads an intermediate level as a divider — a section holds no groups', () => {
    const result = plan('Nome;Grupo\nMu;Cavaleiros / Bronze / Aço', coll);
    expect(result.newGroups.map(node => node.name)).toEqual(['Bronze', 'Aço']);
    expect(result.rows[0].item.sectionId).toBe('');
  });

  it('still creates a group when the name is nobody’s divider', () => {
    const result = plan('Nome;Grupo\nMu;Cavaleiros / Prata', coll);
    expect(result.newGroups.map(node => node.name)).toEqual(['Prata']);
    expect(result.rows[0]).toMatchObject({ newGroup: true });
  });

  it('gives the explicit Seção column the last word', () => {
    const [row] = plan('Nome;Grupo;Seção\nMu;Cavaleiros / Bronze;Ouro', coll).rows;
    expect(row.item).toMatchObject({ groupId: 'g1', sectionId: 's2' });
  });

  it('spells the whole destination in the preview, divider included', () => {
    const [row] = plan('Nome;Grupo\nMu;Cavaleiros / Bronze', coll).rows;
    expect(row.groupPath).toBe('Cavaleiros');
    expect(row.sectionName).toBe('Bronze');
  });

  it('leaves a divider alone when the cell names the group itself', () => {
    const stocked = collection({
      groups,
      sections,
      items: [item('i1', 'Mu', 'g1', { sectionId: 's1' })],
    });
    const [row] = plan('Nome;Grupo\nMu;Cavaleiros', stocked, { duplicates: 'update' }).rows;
    expect(row.item.sectionId).toBe('s1');
  });
});

describe('planCsvImport — limits and edges', () => {
  it('refuses a file past the row ceiling, in one message', () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `Item ${i}`);
    const result = plan(['Nome', ...rows].join('\n'));
    expect(result.rows).toEqual([]);
    expect(result.issues[0].key).toBe('csvImport.error.tooManyRows');
  });

  it('reads an empty paste as an empty plan, not an error', () => {
    expect(plan('   ')).toMatchObject({ rows: [], issues: [], created: 0 });
  });

  it('reads a comma file as readily as a semicolon one', () => {
    expect(plan('Nome,Grupo,Ano\nSeiya,Bronze,2006').created).toBe(1);
  });

  it('survives a name holding the delimiter, when quoted', () => {
    const [row] = plan('Nome;Grupo\n"Seiya; Pégaso";Bronze').rows;
    expect(row.item.name).toBe('Seiya; Pégaso');
  });
});

describe('planCsvImport — a group whose name contains a slash', () => {
  const acdc = collection({
    groups: [group('rock', 'Rock'), group('g1', 'AC/DC', 'rock'), group('live', 'Live', 'g1')],
    items: [item('i1', 'Back in Black', 'g1')],
  });

  it('is found by its own name instead of read as a path', () => {
    const result = plan('Nome;Grupo\nBack in Black;AC/DC\nPowerage;AC/DC', acdc);
    expect(result.newGroups).toEqual([]);
    expect(result.skipped).toBe(1);
    expect(result.rows[1].item.groupId).toBe('g1');
  });

  it('answers to its own name while it is the open group', () => {
    const result = plan('Nome;Grupo\nPowerage;AC/DC', acdc, { scopeId: 'g1' });
    expect(result.newGroups).toEqual([]);
    expect(result.rows[0].item.groupId).toBe('g1');
  });

  it('is found as one level of a longer path', () => {
    const result = plan('Nome;Grupo\nPowerage;Rock / AC/DC\nIf You Want Blood;Rock / AC/DC / Live', acdc);
    expect(result.newGroups).toEqual([]);
    expect(result.rows.map(row => row.item.groupId)).toEqual(['g1', 'live']);
  });

  it('works for a divider too', () => {
    const result = plan(
      'Nome;Grupo\nPowerage;Rock / Anos 80/90',
      collection({
        groups: [group('rock', 'Rock')],
        sections: [{ id: 's1', groupId: 'rock', name: 'Anos 80/90', target: null }],
      }),
    );
    expect(result.newGroups).toEqual([]);
    expect(result.rows[0].item).toMatchObject({ groupId: 'rock', sectionId: 's1' });
  });
});

describe('planCsvImport — what the server would refuse', () => {
  // One such row used to pass the preview and then fail the whole file.
  const long = (n: number) => 'x'.repeat(n);
  const cases: [string, string][] = [
    ['a name that is too long', `Nome\n${long(201)}\nBoa`],
    ['a description that is too long', `Nome;Descrição\nRuim;${long(4001)}\nBoa;ok`],
    ['a tag that is too long', `Nome;Tags\nRuim;${long(51)}\nBoa;ok`],
    ['a custom value that is too long', `Nome;Origem\nRuim;${long(1001)}\nBoa;ok`],
    ['a group name that is too long', `Nome;Grupo\nRuim;${long(201)}\nBoa;Ouro`],
    ['a year past the limit', 'Nome;Ano\nRuim;19992001\nBoa;1999'],
    ['a span of years', 'Nome;Ano\nRuim;1999-2001\nBoa;1999'],
    ['a year in words', 'Nome;Ano\nRuim;desconhecido\nBoa;1999'],
    ['a value past the limit', 'Nome;Valor\nRuim;99999999999\nBoa;10'],
    ['a negative value', 'Nome;Valor\nRuim;-5\nBoa;10'],
    ['a value in words', 'Nome;Valor\nRuim;a combinar\nBoa;10'],
    ['51 copies', 'Nome;Exemp.\nRuim;51\nBoa;50'],
  ];

  for (const [what, text] of cases) {
    it(`leaves out ${what}, names its line and keeps the rest`, () => {
      const result = plan(text);
      expect(result.rows.map(row => row.item.name)).toEqual(['Boa']);
      expect(result.issues.map(issue => issue.line)).toEqual([2]);
      expect(result.newGroups.map(node => node.name)).toEqual(text.includes('Ouro') ? ['Ouro'] : []);
    });
  }

  it('leaves out a column whose heading is too long, and keeps the rows', () => {
    const result = plan(`Nome;${long(101)}\nBoa;1`);
    expect(result.issues.map(issue => issue.line)).toEqual([1]);
    expect(result.rows[0].item.custom).toEqual([]);
    expect(result.newFields).toEqual([]);
  });

  it('still clears a value with a blank or a dash', () => {
    const before = collection({ items: [item('i1', 'A', '', { value: 9 }), item('i2', 'B', '', { value: 9 })] });
    const result = plan('Nome;Valor\nA;\nB;—', before, { duplicates: 'update' });
    expect(result.rows.map(row => row.item.value)).toEqual([0, 0]);
  });

  it('reads a dash in the group column as no group', () => {
    const result = plan('Nome;Grupo\nSeiya;—');
    expect(result.newGroups).toEqual([]);
    expect(result.rows[0].item.groupId).toBe('');
  });
});

describe('applyCsvImport', () => {
  it('leaves manual order alone: updates in place, creations at the end', () => {
    const before = collection({
      groups: [group('g1', 'Ouro')],
      items: [item('i1', 'A', 'g1'), item('i2', 'B', 'g1'), item('i3', 'C', 'g1')],
    });
    const result = plan('Nome;Grupo;Valor\nB;Ouro;50\nD;Ouro;60', before, {
      duplicates: 'update',
    });
    const after = applyCsvImport(before, result);
    expect(after.items.map(i => i.name)).toEqual(['A', 'B', 'C', 'D']);
    expect(after.items[1].value).toBe(50);
  });

  it('writes nothing for a plan of nothing but skips', () => {
    const before = collection({ groups: [group('g1', 'Ouro')], items: [item('i1', 'A', 'g1')] });
    const after = applyCsvImport(before, plan('Nome;Grupo\nA;Ouro', before));
    expect(after.items).toEqual(before.items);
    expect(after.groups).toEqual(before.groups);
  });

  it('declares the planned fields on the group that is to hold them', () => {
    const before = collection({ groups: [group('g1', 'Ouro')] });
    const after = applyCsvImport(before, plan('Nome;Grupo;Nº\nMu;Ouro;07', before));
    expect(after.groups.find(g => g.id === 'g1')!.fields).toEqual([
      { name: 'Nº', type: 'number', scope: 'item' },
    ]);
    expect(before.groups[0].fields).toEqual([]);
  });

  it('keeps everything about the collection it was not asked to change', () => {
    const before = collection({ description: 'minha coleção', linkShare: true, currency: 'BRL' });
    const after = applyCsvImport(before, plan('Nome\nSeiya', before));
    expect(after.description).toBe('minha coleção');
    expect(after.linkShare).toBe(true);
    expect(after.currency).toBe('BRL');
  });
});

describe('planCsvImport — the new-group mark', () => {
  it('marks every row landing in a group that does not exist yet', () => {
    const result = plan('Nome;Grupo\nA;Prata\nB;Prata\nC;Prata');
    expect(result.rows.map(row => row.newGroup)).toEqual([true, true, true]);
    expect(result.newGroups).toHaveLength(1);
  });

  it('marks none of them when the group is already there', () => {
    const result = plan('Nome;Grupo\nA;Ouro\nB;Ouro', collection({ groups: [group('g1', 'Ouro')] }));
    expect(result.rows.map(row => row.newGroup)).toEqual([false, false]);
  });
});
