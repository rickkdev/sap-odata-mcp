import type { Version } from '../config.js';
import { entities, isDecimalField, type Entity, type Row } from '../entities.js';

type Scalar = string | number | boolean;
type Predicate = (row: Row) => boolean;

function compare(actual: unknown, expected: Scalar): number | undefined {
  if (actual === undefined || actual === null || typeof actual === 'object') return undefined;
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' && (typeof actual !== 'string' || !actual.trim())) return undefined;
    const number = Number(actual);
    return Number.isFinite(number) ? Math.sign(number - expected) : undefined;
  }
  if (typeof actual !== typeof expected) return undefined;
  return actual === expected ? 0 : (actual as Scalar) < expected ? -1 : 1;
}

function parseFilter(raw: string, fields: ReadonlySet<string>, entity: Entity, version: Version): Predicate[] {
  const predicates: Predicate[] = [];
  const clause = /([A-Za-z][A-Za-z0-9]*) (eq|ne|gt|ge|lt|le) ('(?:[^']|'')*'|-?\d+(?:\.\d+)?(?:(?:e[+-]?\d+)|M)?|true|false)(?: (and) |$)/iy;
  let offset = 0;
  while (offset < raw.length) {
    clause.lastIndex = offset;
    const match = clause.exec(raw);
    if (!match || !fields.has(match[1]!) || (match[4] && clause.lastIndex === raw.length)) {
      throw new Error('Invalid or unsupported filter');
    }
    const [, field, op, literal] = match as unknown as [string, string, string, string];
    const suffixed = /m$/i.test(literal);
    if (suffixed && (version !== 'v2' || !isDecimalField(entity, field))) {
      throw new Error('Unexpected decimal suffix');
    }
    const expected = literal.startsWith("'") ? literal.slice(1, -1).replaceAll("''", "'") :
      literal === 'true' ? true : literal === 'false' ? false : Number(suffixed ? literal.slice(0, -1) : literal);
    predicates.push((row) => {
      const delta = compare(row[field], expected);
      if (delta === undefined) return false;
      switch (op) {
        case 'eq': return delta === 0;
        case 'ne': return delta !== 0;
        case 'gt': return delta > 0;
        case 'ge': return delta >= 0;
        case 'lt': return delta < 0;
        case 'le': return delta <= 0;
        default: return false;
      }
    });
    offset = clause.lastIndex;
  }
  if (!predicates.length) throw new Error('Empty filter');
  return predicates;
}

function nonnegative(raw: string | null, fallback: number) {
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error('Invalid row limit');
  return Number(raw);
}

export function applyQuery(rows: Row[], params: URLSearchParams, entity: Entity, version: Version): Row[] {
  const fields = new Set<string>(entities[entity].fields);
  const selected = params.get('$select')?.split(',');
  if (selected?.some((field) => !fields.has(field))) throw new Error('Invalid selected field');
  const filter = params.get('$filter');
  const predicates = filter === null ? [] : parseFilter(filter, fields, entity, version);
  const orderBy = params.get('$orderby')?.split(',').map((value) => {
    const match = /^([A-Za-z][A-Za-z0-9]*)(?: (asc|desc))?$/.exec(value.trim());
    if (!match || !fields.has(match[1]!)) throw new Error('Invalid sort field');
    return { field: match[1]!, direction: match[2] === 'desc' ? -1 : 1 };
  });
  const skip = nonnegative(params.get('$skip'), 0);
  const top = nonnegative(params.get('$top'), rows.length);
  const filtered = rows.filter((row) => predicates.every((predicate) => predicate(row)));
  if (orderBy) filtered.sort((a, b) => {
    for (const { field, direction } of orderBy) {
      const av = a[field];
      const bv = b[field];
      const numeric = isDecimalField(entity, field);
      const delta = numeric ? Number(av) - Number(bv) : String(av ?? '').localeCompare(String(bv ?? ''), 'de');
      if (delta) return delta * direction;
    }
    return 0;
  });
  return filtered.slice(skip, skip + top).map((row) => selected ?
    Object.fromEntries(selected.map((field) => [field, row[field]])) : row);
}
