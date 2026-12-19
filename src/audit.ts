import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type ApprovalStatus = 'not_required' | 'not_created' | 'pending' | 'approved' |
  'rejected' | 'succeeded' | 'failed';

export interface AuditEvent {
  event: 'tool_call' | 'approval_decision' | 'write_result';
  actor: string;
  tool: string;
  odataQuery: string | null;
  redactedPayload: Record<string, unknown> | null;
  approvalStatus: ApprovalStatus;
  approvalId?: string;
  outcome: 'ok' | 'error';
  latencyMs: number;
}

export class AuditLog {
  constructor(private readonly path: string) {}

  write(event: AuditEvent) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    appendFileSync(this.path, JSON.stringify({ timestamp: new Date().toISOString(), ...event }) + '\n', {
      mode: 0o600,
    });
  }
}
