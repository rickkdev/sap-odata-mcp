import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { entities, entityNames, sandboxPath, sandboxWritePaths } from '../entities.js';
import { draftInput, statusInput } from '../inputs.js';
import { fixtures } from './fixtures.js';
import { applyQuery } from './query.js';

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const bytes: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 64000) throw new Error('Payload too large');
    bytes.push(chunk);
  }
  return JSON.parse(Buffer.concat(bytes).toString('utf8'));
}

export function createMockSap() {
  const data = structuredClone(fixtures);
  const csrf = randomUUID();
  const session = randomUUID();
  const drafts: object[] = [];
  return createServer(async (request, response) => {
    let url: URL;
    try {
      url = new URL(request.url ?? '/', 'http://mock.sap');
    } catch {
      json(response, 400, { error: { message: 'Invalid request URL' } });
      return;
    }
    const { pathname } = url;
    const method = request.method;
    if (method === 'GET' && pathname === '/healthz') {
      json(response, 200, { status: 'ok' });
      return;
    }
    if (method === 'GET' && pathname === '/sandbox/csrf') {
      if (request.headers['x-csrf-token'] === 'Fetch') {
        response.setHeader('X-CSRF-Token', csrf);
        response.setHeader('Set-Cookie', `SAP_SESSIONID=${session}; Path=/; HttpOnly`);
      }
      json(response, 200, {});
      return;
    }
    const { draft, status } = sandboxWritePaths;
    if (method === 'GET' && pathname === draft) {
      json(response, 200, { value: drafts });
      return;
    }
    if (method === 'POST' && (pathname === draft || pathname === status)) {
      if (request.headers['x-csrf-token'] !== csrf ||
        !request.headers.cookie?.split(/;\s*/).includes(`SAP_SESSIONID=${session}`)) {
        response.setHeader('X-CSRF-Token', 'Required');
        json(response, 403, { error: { message: 'CSRF token and session required' } });
        return;
      }
      try {
        const body = await readJson(request);
        if (pathname === draft) {
          const parsed = draftInput.parse(body);
          const row = { DraftID: randomUUID(), ...parsed };
          drafts.push(row);
          json(response, 201, row);
          return;
        }
        const parsed = statusInput.parse(body);
        const row = data.sales_orders.find(({ SalesOrder }) => SalesOrder === parsed.SalesOrder);
        if (!row) {
          json(response, 404, { error: { message: 'Sales order not found' } });
          return;
        }
        row.OverallSDProcessStatus = parsed.status === 'blocked' ? 'B' : 'A';
        json(response, 200, { SalesOrder: parsed.SalesOrder, status: parsed.status });
      } catch {
        json(response, 400, { error: { message: 'Invalid write payload' } });
      }
      return;
    }
    if (method === 'GET') {
      for (const version of ['v2', 'v4'] as const) {
        const entity = entityNames.find((key) => sandboxPath(key, version) === pathname);
        if (!entity) continue;
        try {
          const rows = applyQuery(data[entity], url.searchParams, entities[entity].fields);
          response.setHeader(version === 'v2' ? 'DataServiceVersion' : 'OData-Version',
            version === 'v2' ? '2.0' : '4.0');
          json(response, 200, version === 'v2' ? { d: { results: rows } } : { value: rows });
        } catch {
          json(response, 400, { error: { message: 'Invalid or unsupported OData query' } });
        }
        return;
      }
    }
    json(response, 404, { error: { message: 'Unknown sandbox route' } });
  });
}
