import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { AuditEvent, AuditLog } from './audit.js';
import { operationInput, type Operation, type WriteKind } from './inputs.js';
import { requireWrite, type Policy } from './policy.js';
import type { SapClient } from './sap.js';

const idSchema = z.uuid();
const requestSchema = z.strictObject({
  id: idSchema,
  actor: z.string(),
  createdAt: z.iso.datetime(),
  operation: operationInput,
  target: z.url(),
  status: z.enum(['pending', 'rejected', 'executing', 'succeeded', 'failed']),
  decidedBy: z.string().optional(),
  decidedAt: z.iso.datetime().optional(),
});
type ApprovalRequest = z.output<typeof requestSchema>;

export const writeTools = {
  draft: 'request_draft_order',
  status: 'request_order_status_update',
} satisfies Record<WriteKind, string>;

export class Approvals {
  constructor(private readonly dir: string) {}

  private path(id: string) {
    return join(this.dir, `${idSchema.parse(id)}.json`);
  }

  async enqueue(actor: string, operation: Operation, target: string, beforePublish: (id: string) => void) {
    const request: ApprovalRequest = {
      id: randomUUID(), actor, operation, target, createdAt: new Date().toISOString(), status: 'pending',
    };
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const temp = join(this.dir, `${request.id}.new`);
    await writeFile(temp, JSON.stringify(request), { flag: 'wx', mode: 0o600 });
    try {
      beforePublish(request.id);
      await rename(temp, this.path(request.id));
    } catch (err) {
      await rm(temp, { force: true });
      throw err;
    }
    return request;
  }

  async get(id: string) {
    const request = requestSchema.parse(JSON.parse(await readFile(this.path(id), 'utf8')));
    if (request.id !== id) throw new Error('Approval record ID mismatch');
    return request;
  }

  async list() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const names = (await readdir(this.dir)).filter((name) =>
      name.endsWith('.json') && idSchema.safeParse(name.slice(0, -5)).success);
    const requests = await Promise.all(names.map((name) => this.get(name.slice(0, -5))));
    return requests.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private async save(request: ApprovalRequest) {
    const temp = join(this.dir, `${request.id}.${randomUUID()}.new`);
    await writeFile(temp, JSON.stringify(request), { flag: 'wx', mode: 0o600 });
    await rename(temp, this.path(request.id));
  }

  async decide(id: string, decision: 'approve' | 'reject', approver: string,
    policy: Policy, sap: SapClient, audit: AuditLog) {
    const path = this.path(id);
    const lock = `${path}.lock`;
    const started = performance.now();
    await mkdir(lock, { mode: 0o700 });
    try {
      const request = await this.get(id);
      if (request.status !== 'pending') throw new Error(`Request is already ${request.status}`);

      const { operation } = request;
      if (decision === 'approve') {
        requireWrite(policy, operation.kind);
        if (sap.writeTarget(operation.kind) !== request.target) {
          throw new Error('SAP write target changed after enqueue; reject and request again');
        }
      }
      const base = {
        actor: approver,
        tool: writeTools[operation.kind],
        odataQuery: new URL(request.target).pathname,
        redactedPayload: null,
        approvalId: id,
      };
      // Refuse to dispatch if the human decision cannot be audited.
      audit.write({
        ...base, event: 'approval_decision', outcome: 'ok',
        approvalStatus: decision === 'reject' ? 'rejected' : 'approved',
        latencyMs: Math.round(performance.now() - started),
      });
      request.status = decision === 'reject' ? 'rejected' : 'executing';
      request.decidedBy = approver;
      request.decidedAt = new Date().toISOString();
      await this.save(request);
      if (decision === 'reject') return request.status;

      let outcome: AuditEvent['outcome'] = 'ok';
      try {
        await sap.write(operation);
        request.status = 'succeeded';
      } catch {
        request.status = 'failed';
        outcome = 'error';
      }
      await this.save(request);
      audit.write({
        ...base, event: 'write_result', outcome, approvalStatus: request.status,
        latencyMs: Math.round(performance.now() - started),
      });
      return request.status;
    } finally {
      await rm(lock, { recursive: true });
    }
  }
}
