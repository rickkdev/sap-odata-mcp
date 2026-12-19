import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import { entities, entityNames, type Entity, type Row } from './entities.js';
import { writePayloadFields, type WriteKind } from './inputs.js';

const rule = z.strictObject({
  maxRows: z.number().int().min(1).max(1000),
  redactFields: z.array(z.string()),
});
const schema = z.strictObject({
  entities: z.partialRecord(z.enum(entityNames), rule),
  writes: z.array(z.enum(['draft', 'status'])).default([]),
});
export type Policy = z.output<typeof schema>;

export function loadPolicy(path: string): Policy {
  const policy = schema.parse(parse(readFileSync(path, 'utf8')));
  for (const entity of entityNames) {
    const allowed = new Set<string>(entities[entity].fields);
    if (entity === 'sales_orders') for (const field of writePayloadFields) allowed.add(field);
    for (const field of policy.entities[entity]?.redactFields ?? []) {
      if (!allowed.has(field)) throw new Error(`Unknown redaction field for ${entity}: ${field}`);
    }
  }
  return policy;
}

export function readableFields(policy: Policy, entity: Entity): string[] {
  const rule = policy.entities[entity];
  if (!rule) throw new Error('Entity denied by policy');
  const visible = entities[entity].fields.filter((field) => !rule.redactFields.includes(field));
  if (!visible.length) throw new Error('No readable fields permitted by policy');
  return visible;
}

export function requireWrite(policy: Policy, kind: WriteKind): void {
  if (!policy.entities.sales_orders || !policy.writes.includes(kind)) {
    throw new Error('Write denied by policy');
  }
}

export function redactPayload(policy: Policy, entity: Entity, payload: Row): Row {
  const fields = new Set(policy.entities[entity]?.redactFields);
  function redact(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
        key, fields.has(key) ? '[REDACTED]' : redact(entry),
      ]));
    }
    return value;
  }
  return redact(payload) as Row;
}
