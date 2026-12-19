import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { writeTools } from './approvals.js';
import type { AuditEvent } from './audit.js';
import { entityNames } from './entities.js';
import { draftInput, readInput, statusInput, operationInput } from './inputs.js';
import { redactPayload, requireWrite } from './policy.js';
import { buildQuery } from './query.js';
import type { Runtime } from './runtime.js';

const descriptions = {
  business_partners: 'business partners',
  sales_orders: 'sales orders',
  purchase_orders: 'purchase orders',
  invoices: 'supplier invoices',
  stock_levels: 'material stock levels',
};

const readTools = new Map(entityNames.map((entity) => [`list_${entity}`, entity]));
const inputSchema = z.toJSONSchema(readInput, { io: 'input' });
const tools = [
  ...Array.from(readTools, ([name, entity]) => ({
    name, description: `List SAP ${descriptions[entity]} with policy-controlled filters and row limits.`,
    inputSchema, annotations: { readOnlyHint: true, openWorldHint: true },
  })),
  {
    name: writeTools.draft,
    description: 'Queue a sales order draft for human approval. Does not write to SAP.',
    inputSchema: z.toJSONSchema(draftInput, { io: 'input' }),
  },
  {
    name: writeTools.status,
    description: 'Queue an open/blocked sales order status change for human approval. Does not write to SAP.',
    inputSchema: z.toJSONSchema(statusInput, { io: 'input' }),
  },
];

function result(value: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}

function failure(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

class AuditUnavailable extends Error {}

export function createMcp(runtime: Runtime) {
  const { actor, approvals, audit, policy, sap } = runtime;
  const activeWrites = new Set(
    policy.entities.sales_orders ? policy.writes.filter((kind) => sap.hasWriteAdapter(kind)) : [],
  );
  const server = new Server({ name: 'sap-odata-mcp', version: '0.1.0' }, {
    capabilities: { tools: {} },
  });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.filter(({ name }) => {
      const entity = readTools.get(name);
      return entity ? Boolean(policy.entities[entity]) :
        activeWrites.has(name === writeTools.draft ? 'draft' : 'status');
    }),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const started = performance.now();
    const entity = readTools.get(params.name);
    const kind = params.name === writeTools.draft ? 'draft' :
      params.name === writeTools.status ? 'status' : undefined;
    const event: AuditEvent = {
      event: 'tool_call',
      actor,
      tool: entity || kind ? params.name : '[unknown_tool]',
      odataQuery: null,
      redactedPayload: null,
      approvalStatus: kind ? 'not_created' : 'not_required',
      outcome: 'error',
      latencyMs: 0,
    };
    let reply: CallToolResult;
    try {
      if (entity) {
        const input = readInput.parse(params.arguments ?? {});
        const { path, version } = sap.readRoute(entity);
        const query = buildQuery(policy, entity, input, version);
        event.odataQuery = `${path}?${query.auditParams}`;
        reply = result({ entity, rows: await sap.read(entity, query) });
      } else if (kind) {
        requireWrite(policy, kind);
        if (!activeWrites.has(kind)) throw new Error('No SAP adapter configured for this write');
        const operation = operationInput.parse({ kind, payload: params.arguments ?? {} });
        event.redactedPayload = redactPayload(policy, 'sales_orders', operation.payload);
        const target = sap.writeTarget(kind);
        event.odataQuery = new URL(target).pathname;
        const queued = await approvals.enqueue(actor, operation, target, (id) => {
          try {
            audit.write({
              ...event, approvalStatus: 'pending', approvalId: id, outcome: 'ok',
              latencyMs: Math.round(performance.now() - started),
            });
          } catch {
            throw new AuditUnavailable();
          }
        });
        return result({ approvalId: queued.id, status: queued.status });
      } else {
        throw new Error('Unknown tool');
      }
      event.outcome = 'ok';
    } catch (err) {
      if (err instanceof AuditUnavailable) {
        console.error('Failed to write tool audit record');
        return failure('Audit log is unavailable');
      }
      reply = failure(err instanceof z.ZodError ? 'Invalid tool arguments' :
        err instanceof Error && !('code' in err) ? err.message : 'Tool execution failed');
    }
    event.latencyMs = Math.round(performance.now() - started);
    try {
      audit.write(event);
    } catch {
      console.error('Failed to write tool audit record');
      return failure('Audit log is unavailable');
    }
    return reply;
  });
  return server;
}
