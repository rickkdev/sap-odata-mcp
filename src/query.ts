import type { Version } from './config.js';
import { isDecimalField, type Entity } from './entities.js';
import type { ReadInput } from './inputs.js';
import { readableFields, type Policy } from './policy.js';

const decimalNumber = new Intl.NumberFormat('en-US', {
  useGrouping: false, maximumSignificantDigits: 21,
});

function literal(value: string | number | boolean, decimal: boolean, version: Version): string {
  if (decimal) {
    const text = typeof value === 'number' ? decimalNumber.format(value) : value;
    if (typeof text !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(text)) {
      throw new Error('Invalid decimal filter value');
    }
    return version === 'v2' ? text + 'M' : text;
  }
  return typeof value === 'string' ? "'" + value.replaceAll("'", "''") + "'" : String(value);
}

export function buildQuery(policy: Policy, entity: Entity, input: ReadInput, version: Version) {
  const visible = new Set(readableFields(policy, entity));
  const fields = [...new Set(input.select ?? visible)];
  const referenced = [
    ...fields, ...(input.filters ?? []).map(({ field }) => field),
    ...(input.orderBy ? [input.orderBy.field] : []),
  ];
  if (referenced.some((field) => !visible.has(field))) throw new Error('Field denied by policy');

  const top = Math.min(input.top ?? Infinity, policy.entities[entity]!.maxRows);
  const params = new URLSearchParams({ $top: String(top), $select: fields.join(',') });
  if (input.skip !== undefined) params.set('$skip', String(input.skip));
  if (input.orderBy) params.set('$orderby', `${input.orderBy.field} ${input.orderBy.direction}`);
  const filters = input.filters ?? [];
  if (filters.length) params.set('$filter', filters.map(
    ({ field, op, value }) => `${field} ${op} ${literal(value, isDecimalField(entity, field), version)}`,
  ).join(' and '));
  const auditParams = new URLSearchParams(params);
  if (filters.length) auditParams.set('$filter', filters.map(
    ({ field, op }) => `${field} ${op} [REDACTED]`,
  ).join(' and '));
  return { params, auditParams, fields, top };
}
