import type { sapConfig } from './config.js';
import type { Entity, Row } from './entities.js';
import type { Operation, WriteKind } from './inputs.js';
import type { buildQuery } from './query.js';

export class SapClient {
  constructor(private readonly config: ReturnType<typeof sapConfig>) {}

  private async request(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (this.config.authorization) headers.set('Authorization', this.config.authorization);
    let response: Response;
    try {
      response = await fetch(new URL(path, this.config.base), {
        ...init, headers, redirect: 'error', signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new Error('SAP request failed or timed out');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`SAP returned HTTP ${response.status}`);
    }
    return response;
  }

  readRoute(entity: Entity) {
    return this.config.reads[entity];
  }

  async read(entity: Entity, query: ReturnType<typeof buildQuery>): Promise<Row[]> {
    const route = this.readRoute(entity);
    const params = query.params.toString().replaceAll('+', '%20');
    const response = await this.request(`${route.path}?${params}`);
    const body = await response.json().catch(() => null) as
      { d?: { results?: unknown }; value?: unknown } | null;
    const rows = route.version === 'v2' ? body?.d?.results : body?.value;
    if (!Array.isArray(rows)) throw new Error('SAP returned an unexpected OData collection');
    return rows.slice(0, query.top).map((row: unknown) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error('SAP returned an unexpected OData row');
      }
      return Object.fromEntries(query.fields.flatMap((field) => {
        if (!Object.hasOwn(row, field)) return [];
        const value = (row as Row)[field];
        if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
          throw new Error('SAP returned an unexpected OData field');
        }
        return [[field, value]];
      }));
    });
  }

  private writeAdapter(kind: WriteKind) {
    const path = this.config.writes[kind];
    const { csrf } = this.config;
    return path && csrf ? { path, csrf } : undefined;
  }

  hasWriteAdapter(kind: WriteKind) {
    return Boolean(this.writeAdapter(kind));
  }

  writeTarget(kind: WriteKind) {
    const adapter = this.writeAdapter(kind);
    if (!adapter) throw new Error('No SAP adapter configured for this write');
    return new URL(adapter.path, this.config.base).href;
  }

  async write(operation: Operation): Promise<void> {
    const adapter = this.writeAdapter(operation.kind);
    if (!adapter) throw new Error('No SAP adapter configured for this write');
    const session = await this.request(adapter.csrf, { headers: { 'X-CSRF-Token': 'Fetch' } });
    const csrf = session.headers.get('X-CSRF-Token');
    const cookies = session.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]).join('; ');
    await session.body?.cancel();
    if (!csrf || /^(required|fetch)$/i.test(csrf)) throw new Error('SAP did not issue a CSRF token');
    const headers = new Headers({ 'Content-Type': 'application/json', 'X-CSRF-Token': csrf });
    if (cookies) headers.set('Cookie', cookies);
    const response = await this.request(adapter.path, {
      method: 'POST', headers, body: JSON.stringify(operation.payload),
    });
    await response.body?.cancel();
  }
}
