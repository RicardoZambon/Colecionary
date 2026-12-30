import type { MessageKey } from '../../../core/i18n';
import { Collection, Item } from '../../../core/models';
import { guardCell, toCsv } from '../../../core/utils/csv.util';
import { conditionLabelKey } from '../../../shared/ui/badge/badge';
import { fieldCell, fieldNames, groupCell, sectionCell, tagsCell } from './csv-format';
import { resolveColumns } from './csv-import';

/**
 * The collection's items as a spreadsheet that the import reads back.
 *
 * One row per item, under the headings the import knows (rule 21). What a row
 * cannot hold stays out: photos, and what belongs to a single copy, such as the
 * price paid. The `ID do item` column is what protects them. It leads the import
 * to the same item, and the import never touches what the file does not name.
 */

export interface CsvExportOptions {
  t: (key: MessageKey) => string;
  /** What the reader's language puts before the cents, so a sheet sees a number. */
  decimal: string;
}

export function exportItems(collection: Collection, { t, decimal }: CsvExportOptions): string {
  const fields = fieldNames(collection);
  const header = [
    t('itemList.name'),
    t('itemList.group'),
    t('itemForm.section'),
    t('itemList.year'),
    t('itemList.copies'),
    t('itemList.condition'),
    t('itemList.value'),
    t('itemForm.tags'),
    t('itemForm.description'),
    t('csvExport.itemId'),
  ];

  // Asked of the import itself: any name it would not read back as this very
  // field gets the explicit spelling.
  const plain = resolveColumns([...header, ...fields]).slice(header.length);
  const headings = fields.map((name, i) =>
    plain[i].role === 'field' && plain[i].field === name
      ? name
      : `${t('csvExport.fieldPrefix')}: ${name}`,
  );

  // Worked out once per group: a large collection has far more items than groups.
  const paths = new Map<string, string>();
  const pathFor = (id: string) => {
    if (!paths.has(id)) paths.set(id, groupCell(collection.groups, id));
    return paths.get(id)!;
  };

  const rows = collection.items.map(item => [
    item.name,
    pathFor(item.groupId),
    sectionCell(collection, item),
    String(item.year),
    String(item.copies.length),
    conditionCell(item, t),
    // Blank, not zero: zero is what "nobody estimated this" is stored as.
    item.value ? item.value.toFixed(2).replace('.', decimal) : '',
    tagsCell(item),
    item.description,
    item.id,
    ...fields.map(name => fieldCell(collection, item, name)),
  ]);

  return toCsv([[...header, ...headings], ...rows].map(row => row.map(guardCell)));
}

/** `Perfeito ×2 + Bom`: every copy's condition, in the order of the copies. */
function conditionCell(item: Item, t: CsvExportOptions['t']): string {
  if (!item.copies.length) return t('badge.wanted');
  const runs: { condition: Item['copies'][number]['condition']; count: number }[] = [];
  for (const { condition } of item.copies) {
    const last = runs[runs.length - 1];
    if (last?.condition === condition) last.count++;
    else runs.push({ condition, count: 1 });
  }
  return runs
    .map(({ condition, count }) => {
      const label = t(conditionLabelKey(condition));
      return count > 1 ? `${label} ×${count}` : label;
    })
    .join(' + ');
}

/** `minha-colecao-2026-12-27.csv`, safe on every system. */
export function exportFileName(collectionName: string, today: string): string {
  const slug = collectionName
    .normalize('NFD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .toLowerCase()
    .slice(0, 60);
  return `${slug || 'colecionary'}-${today}.csv`;
}
