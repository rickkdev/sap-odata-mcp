import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMcpHttp } from '../src/http.js';
import { sandboxPath, sandboxWritePaths } from '../src/entities.js';
import { createMcp } from '../src/mcp.js';
import { createMockSap } from '../src/mock/server.js';
import { createRuntime, type Runtime } from '../src/runtime.js';

const token = 'test-token-for-mcp-http-only';
const draft = {
  SoldToParty: '1000001', SalesOrganization: 'DE10', SalesOrderType: 'OR',
  DistributionChannel: '10', OrganizationDivision: '00', PurchaseOrderByCustomer: 'INTERNAL-REF',
  Items: [{ Material: 'WELLE-25', RequestedQuantity: 20, RequestedQuantityUnit: 'ST' }],
};

async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  return `http://127.0.0.1:${address.port}`;
}

describe('Streamable HTTP MCP → SAP sandbox', () => {
  let dir: string;
  let sapUrl: string;
  let mcpUrl: string;
  let env: NodeJS.ProcessEnv;
  let runtime: Runtime;
  let client: Client;
  let servers: Server[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sap-odata-http-'));
    const mock = createMockSap();
    servers = [mock];
    sapUrl = await listen(mock);
    const policy = join(dir, 'policy.yaml');
    await writeFile(policy, `
entities:
  business_partners: { maxRows: 2, redactFields: [SearchTerm1, AuthorizationGroup] }
  sales_orders: { maxRows: 5, redactFields: [PurchaseOrderByCustomer] }
  purchase_orders: { maxRows: 5, redactFields: [] }
  invoices: { maxRows: 5, redactFields: [InvoicingParty] }
  stock_levels: { maxRows: 5, redactFields: [] }
writes: [draft, status]
`);
    env = {
      SAP_BASE_URL: sapUrl, SAP_SANDBOX: '1', SAP_STOCK_LEVELS_VERSION: 'v4',
      POLICY_PATH: policy, APPROVALS_DIR: join(dir, 'approvals'),
      AUDIT_LOG_PATH: join(dir, 'audit.jsonl'), MCP_ACTOR: 'test-agent',
    };
    runtime = createRuntime(env);
    const mcp = createMcpHttp(runtime, token);
    servers.push(mcp);
    mcpUrl = (await listen(mcp)) + '/mcp';
    client = new Client({ name: 'integration-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
  });

  afterEach(async () => {
    await client?.close();
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    })));
    await rm(dir, { recursive: true, force: true });
  });

  async function audit() {
    return (await readFile(join(dir, 'audit.jsonl'), 'utf8')).trim().split('\n')
      .map((line) => JSON.parse(line));
  }

  async function drafts() {
    return (await fetch(sapUrl + sandboxWritePaths.draft).then((r) => r.json()) as { value: unknown[] }).value;
  }

  async function requestDraft() {
    const queued = await client.callTool({ name: 'request_draft_order', arguments: draft });
    expect(queued.isError).not.toBe(true);
    expect(queued.structuredContent).toMatchObject({ status: 'pending' });
    const { approvalId } = queued.structuredContent as { approvalId: string };
    return approvalId;
  }

  it('discovers and reads all five collections, including stock through v4', async () => {
    const reads = {
      business_partners: 'BusinessPartner',
      sales_orders: 'SalesOrder',
      purchase_orders: 'PurchaseOrder',
      invoices: 'SupplierInvoice',
      stock_levels: 'Material',
    };
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      ...Object.keys(reads).map((entity) => `list_${entity}`),
      'request_draft_order', 'request_order_status_update',
    ]);
    for (const [entity, field] of Object.entries(reads)) {
      const reply = await client.callTool({ name: `list_${entity}`, arguments: { select: [field], top: 1 } });
      expect(reply.structuredContent).toEqual({ entity, rows: [{ [field]: expect.any(String) }] });
    }
    const records = await audit();
    expect(records).toHaveLength(5);
    expect(records.at(-1).odataQuery).toContain(sandboxPath('stock_levels', 'v4'));
    expect(records.every((record) => record.actor === 'test-agent' &&
      record.approvalStatus === 'not_required' && Number.isInteger(record.latencyMs))).toBe(true);
  });

  it.each([false, true])('only exposes configured write tools (draft adapter: %s)', async (hasDraft) => {
    const configured = createRuntime({
      ...env, SAP_SANDBOX: undefined,
      SAP_WRITE_DRAFT_PATH: hasDraft ? sandboxWritePaths.draft : undefined,
      SAP_CSRF_PATH: hasDraft ? '/sandbox/csrf' : undefined,
    });
    const mcp = createMcp(configured);
    const probe = new Client({ name: 'adapter-discovery-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(serverTransport);
      await probe.connect(clientTransport);
      const { tools } = await probe.listTools();
      expect(tools.map(({ name }) => name).filter((name) => name.startsWith('request_')))
        .toEqual(hasDraft ? ['request_draft_order'] : []);
      expect(tools.some(({ name }) => name === 'list_sales_orders')).toBe(true);
      const unlisted = await probe.callTool({
        name: 'request_order_status_update', arguments: { SalesOrder: '5000000010', status: 'blocked' },
      });
      expect(unlisted.isError).toBe(true);
      expect(await configured.approvals.list()).toEqual([]);
    } finally {
      await probe.close();
      await mcp.close();
    }
  });

  it('restricts rows and selected fields, and audits escaped filtered reads without literals', async () => {
    const capped = await client.callTool({ name: 'list_business_partners', arguments: { top: 99 } });
    const { rows } = capped.structuredContent as { rows: Record<string, unknown>[] };
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toHaveProperty('SearchTerm1');
    const sorted = await client.callTool({
      name: 'list_business_partners',
      arguments: { orderBy: { field: 'BusinessPartner', direction: 'desc' }, skip: 1, top: 1 },
    });
    expect(sorted.structuredContent).toMatchObject({ rows: [{ BusinessPartner: '1000002' }] });
    const filtered = await client.callTool({
      name: 'list_business_partners',
      arguments: {
        select: ['BusinessPartner'], filters: [
          { field: 'BusinessPartnerFullName', op: 'eq', value: "O'Neills Werkzeugbau GmbH" },
          { field: 'BusinessPartnerCategory', op: 'eq', value: '2' },
        ],
      },
    });
    expect(filtered.structuredContent).toEqual({
      entity: 'business_partners', rows: [{ BusinessPartner: '1000003' }],
    });
    const records = await audit();
    expect(records[0].odataQuery).toContain('%24top=2');
    expect(records.at(-1).odataQuery).toContain('%5BREDACTED%5D');
    expect(JSON.stringify(records)).not.toContain('Neills');
  });

  it('filters mock invoice amounts in v2 and stock quantities in v4', async () => {
    const invoices = await client.callTool({
      name: 'list_invoices',
      arguments: { select: ['SupplierInvoice'], filters: [{ field: 'InvoiceGrossAmount', op: 'eq', value: '5426.40' }] },
    });
    expect(invoices.structuredContent).toEqual({ entity: 'invoices', rows: [{ SupplierInvoice: '5100000001' }] });
    const stock = await client.callTool({
      name: 'list_stock_levels',
      arguments: { select: ['Material'], filters: [{ field: 'MatlWrhsStkQtyInMatlBaseUnit', op: 'gt', value: 1000 }] },
    });
    expect(stock.structuredContent).toEqual({ entity: 'stock_levels', rows: [{ Material: 'LAGER-6205' }] });
  });

  it('audits argument violations, forbidden selectors, and unknown tool calls without logging input', async () => {
    for (const params of [
      { name: 'list_business_partners', arguments: { select: ['SearchTerm1'] } },
      { name: 'request_order_status_update', arguments: { SalesOrder: '1', status: 'sensitive' } },
      { name: 'sensitive', arguments: {} },
    ]) {
      const result = await client.callTool(params);
      expect(result.isError).toBe(true);
    }
    const records = await audit();
    expect(records.map(({ outcome, approvalStatus }) => [outcome, approvalStatus])).toEqual([
      ['error', 'not_required'], ['error', 'not_created'], ['error', 'not_required'],
    ]);
    expect(JSON.stringify(records)).not.toContain('sensitive');
    expect(await runtime.approvals.list()).toEqual([]);
  });

  it('only creates the draft after approval, at most once even with concurrent decisions', async () => {
    const id = await requestDraft();
    expect(await drafts()).toEqual([]);
    const operator = createRuntime(env);
    expect(await operator.approvals.get(id)).toMatchObject({ status: 'pending', actor: 'test-agent', operation: { payload: draft } });
    const approve = () => operator.approvals.decide(id, 'approve', 'operator:human', operator.policy, operator.sap, operator.audit);
    const decisions = await Promise.allSettled([approve(), approve()]);
    expect(decisions.filter(({ status }) => status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: 'succeeded' }]);
    expect(await drafts()).toMatchObject([{ ...draft, DraftID: expect.any(String) }]);
    expect((await operator.approvals.get(id)).decidedBy).toBe('operator:human');
    const records = await audit();
    expect(records.map(({ approvalStatus }) => approvalStatus)).toEqual(['pending', 'approved', 'succeeded']);
    expect(records.every(({ approvalId }) => approvalId === id)).toBe(true);
    expect(records[0].redactedPayload.PurchaseOrderByCustomer).toBe('[REDACTED]');
    expect(JSON.stringify(records)).not.toContain('INTERNAL-REF');
  });

  it('does not dispatch rejected writes and refuses later approval', async () => {
    const id = await requestDraft();
    const { approvals, policy, sap, audit: log } = runtime;
    await expect(approvals.decide(id, 'reject', 'operator:human', policy, sap, log)).resolves.toBe('rejected');
    await expect(approvals.decide(id, 'approve', 'operator:human', policy, sap, log)).rejects.toThrow('already rejected');
    expect(await drafts()).toEqual([]);
    expect((await audit()).at(-1).approvalStatus).toBe('rejected');
  });

  it('rechecks policy, backend identity and audit availability before executing', async () => {
    const id = await requestDraft();
    const { approvals, policy, audit: log, sap } = runtime;
    await expect(approvals.decide(id, 'approve', 'operator:human', { ...policy, writes: [] }, sap, log))
      .rejects.toThrow('Write denied');
    const configuredElsewhere = createRuntime({ ...env, SAP_WRITE_DRAFT_PATH: '/different-target' });
    await expect(approvals.decide(id, 'approve', 'operator:human', policy, configuredElsewhere.sap, log))
      .rejects.toThrow('SAP write target changed');
    const unwritable = createRuntime({ ...env, AUDIT_LOG_PATH: dir });
    await expect(approvals.decide(id, 'approve', 'operator:human', policy, sap, unwritable.audit))
      .rejects.toThrow('EISDIR');
    expect((await approvals.get(id)).status).toBe('pending');
    expect(await drafts()).toEqual([]);
  });

  it('never publishes an approval request that could not be audited', async () => {
    await writeFile(join(dir, 'blocked-log'), '');
    const unwritable = createRuntime({ ...env, AUDIT_LOG_PATH: join(dir, 'blocked-log', 'audit.jsonl') });
    const mcp = createMcpHttp(unwritable, token);
    servers.push(mcp);
    const unauditableClient = new Client({ name: 'audit-failure-test', version: '1.0.0' });
    try {
      await unauditableClient.connect(new StreamableHTTPClientTransport(new URL((await listen(mcp)) + '/mcp'), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }));
      const reply = await unauditableClient.callTool({ name: 'request_draft_order', arguments: draft });
      expect(reply.isError).toBe(true);
      expect(await runtime.approvals.list()).toEqual([]);
    } finally {
      await unauditableClient.close();
    }
  });

  it('changes SAP order status only when approved and records backend errors', async () => {
    const { approvals, policy, sap, audit: log } = runtime;
    const request = (SalesOrder: string) => client.callTool({
      name: 'request_order_status_update', arguments: { SalesOrder, status: 'blocked' },
    });
    const read = () => client.callTool({
      name: 'list_sales_orders',
      arguments: { filters: [{ field: 'SalesOrder', op: 'eq', value: '5000000010' }] },
    });
    const pending = await request('5000000010');
    const { approvalId } = pending.structuredContent as { approvalId: string };
    expect((await read()).structuredContent).toMatchObject({ rows: [{ OverallSDProcessStatus: 'A' }] });
    await expect(approvals.decide(approvalId, 'approve', 'operator:human', policy, sap, log)).resolves.toBe('succeeded');
    expect((await read()).structuredContent).toMatchObject({ rows: [{ OverallSDProcessStatus: 'B' }] });
    const nonexistent = await request('missing');
    const { approvalId: invalidId } = nonexistent.structuredContent as { approvalId: string };
    await expect(approvals.decide(invalidId, 'approve', 'operator:human', policy, sap, log)).resolves.toBe('failed');
    expect((await audit()).at(-1)).toMatchObject({ approvalStatus: 'failed', outcome: 'error' });
  });

  it('rejects unauthenticated or browser-origin MCP requests and exposes no HTTP approval route', async () => {
    const headers = { Authorization: `Bearer ${token}` };
    expect((await fetch(mcpUrl, { method: 'POST' })).status).toBe(401);
    expect((await fetch(mcpUrl, { method: 'POST', headers: { ...headers, Origin: 'https://example.org' } })).status).toBe(403);
    expect((await fetch(mcpUrl + '/approve', { method: 'POST', headers })).status).toBe(404);
  });

  it('requires both SAP CSRF token and matching session cookie on sandbox writes', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const url = sapUrl + sandboxWritePaths.draft;
    const write = (headers: Record<string, string>) => fetch(url, { method: 'POST', headers, body: JSON.stringify(draft) });
    expect((await write(headers)).status).toBe(403);
    const handshake = await fetch(sapUrl + '/sandbox/csrf', { headers: { 'X-CSRF-Token': 'Fetch' } });
    expect((await write({ ...headers, 'X-CSRF-Token': handshake.headers.get('X-CSRF-Token')! })).status).toBe(403);
    expect(await drafts()).toEqual([]);
  });
});
