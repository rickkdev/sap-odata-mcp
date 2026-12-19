import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sapConfig } from '../src/config.js';
import { readInput } from '../src/inputs.js';
import { loadPolicy, readableFields, redactPayload, requireWrite, type Policy } from '../src/policy.js';
import { buildQuery } from '../src/query.js';

const policy: Policy = {
  entities: { sales_orders: { maxRows: 2, redactFields: ['PurchaseOrderByCustomer'] } },
  writes: ['draft'],
};

describe('policy and OData query', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sap-odata-policy-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('defaults to deny for entities and writes missing from policy', () => {
    const path = join(dir, 'policy.yaml');
    writeFileSync(path, 'entities: {}');
    const loaded = loadPolicy(path);
    expect(() => readableFields(loaded, 'sales_orders')).toThrow('Entity denied');
    expect(() => requireWrite(loaded, 'draft')).toThrow('Write denied');
  });

  it.each([
    'entities: {sales_orders: {maxRows: 0, redactFields: []}}',
    'entities: {custom: {maxRows: 5, redactFields: []}}',
    'entities: {sales_orders: {maxRows: 5, redactFields: [MisspelledField]}}',
  ])('rejects a malformed or unknown policy: %s', (yaml) => {
    const path = join(dir, 'policy.yaml');
    writeFileSync(path, yaml);
    expect(() => loadPolicy(path)).toThrow();
  });

  it('caps the top and projects only visible fields', () => {
    const defaultQuery = buildQuery(policy, 'sales_orders', {}, 'v2');
    const explicit = buildQuery(policy, 'sales_orders', { top: 200, select: ['SalesOrder'], skip: 1 }, 'v2');
    expect(defaultQuery.top).toBe(2);
    expect(defaultQuery.fields).not.toContain('PurchaseOrderByCustomer');
    expect(Object.fromEntries(explicit.params)).toEqual({ $top: '2', $select: 'SalesOrder', $skip: '1' });
  });

  it('blocks selectors, filters, and ordering over non-readable fields', () => {
    for (const args of [
      { select: ['NeverExposed'] },
      { select: ['PurchaseOrderByCustomer'] },
      { filters: [{ field: 'PurchaseOrderByCustomer', op: 'eq', value: 'SECRET' }] },
      { orderBy: { field: 'PurchaseOrderByCustomer' } },
    ]) {
      expect(() => buildQuery(policy, 'sales_orders', readInput.parse(args), 'v2')).toThrow('Field denied');
    }
  });

  it('escapes OData strings and masks all filter literals in audit queries', () => {
    const query = buildQuery(policy, 'sales_orders', readInput.parse({
      filters: [{ field: 'SoldToParty', op: 'eq', value: "O'Neills" }],
    }), 'v2');
    expect(query.params.get('$filter')).toBe("SoldToParty eq 'O''Neills'");
    expect(query.auditParams.get('$filter')).toBe('SoldToParty eq [REDACTED]');
  });

  it.each([
    ['v2', '1234.50M'],
    ['v4', '1234.50'],
  ] as const)('formats decimal filters in %s without exposing the amount to audit', (version, amount) => {
    const input = readInput.parse({ filters: [
      { field: 'TotalNetAmount', op: 'ge', value: '1234.50' },
      { field: 'SoldToParty', op: 'eq', value: '1000001' },
    ] });
    const query = buildQuery(policy, 'sales_orders', input, version);
    expect(query.params.get('$filter')).toBe(`TotalNetAmount ge ${amount} and SoldToParty eq '1000001'`);
    expect(query.auditParams.get('$filter')).toBe('TotalNetAmount ge [REDACTED] and SoldToParty eq [REDACTED]');
  });

  it('formats small decimal numbers without an exponent', () => {
    const input = readInput.parse({ filters: [{ field: 'TotalNetAmount', op: 'gt', value: 1e-7 }] });
    expect(buildQuery(policy, 'sales_orders', input, 'v2').params.get('$filter')).toBe('TotalNetAmount gt 0.0000001M');
  });

  it('redacts policy fields recursively without modifying the submitted body', () => {
    const path = join(dir, 'policy.yaml');
    writeFileSync(path, 'entities: {sales_orders: {maxRows: 5, redactFields: [Material]}}');
    const body = { Items: [{ Material: 'WELLE-25', RequestedQuantity: 2 }] };
    expect(redactPayload(loadPolicy(path), 'sales_orders', body)).toEqual({
      Items: [{ Material: '[REDACTED]', RequestedQuantity: 2 }],
    });
    expect(body.Items[0]?.Material).toBe('WELLE-25');
  });
});

describe('SAP configuration', () => {
  it('supports a v4 override for one entity on a v2 system', () => {
    const config = sapConfig({
      SAP_BUSINESS_PARTNERS_VERSION: 'v4',
      SAP_BUSINESS_PARTNERS_PATH: '/sap/opu/odata4/my_api/0001/BusinessPartner',
    });
    expect(config.reads.business_partners).toEqual({
      version: 'v4', path: '/sap/opu/odata4/my_api/0001/BusinessPartner',
    });
    expect(config.reads.stock_levels.version).toBe('v2');
    expect(config.writes.draft).toBeUndefined();
  });

  it.each([
    { SAP_BASE_URL: 'https://u:p@example.com' },
    { SAP_SALES_ORDERS_PATH: '//elsewhere.example/path' },
    { SAP_SALES_ORDERS_PATH: '/service/../private' },
    { SAP_BEARER_TOKEN: 'test-token' },
    { SAP_WRITE_STATUS_PATH: '/integration/status' },
  ])('rejects unsafe or incomplete SAP configuration: %j', (env) => {
    expect(() => sapConfig(env)).toThrow();
  });
});
