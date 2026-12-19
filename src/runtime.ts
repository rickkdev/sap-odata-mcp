import { Approvals } from './approvals.js';
import { AuditLog } from './audit.js';
import { runtimeConfig, sapConfig } from './config.js';
import { loadPolicy } from './policy.js';
import { SapClient } from './sap.js';

export function createRuntime(env = process.env) {
  const config = runtimeConfig(env);
  return {
    actor: config.actor,
    policy: loadPolicy(config.policyPath),
    sap: new SapClient(sapConfig(env)),
    approvals: new Approvals(config.approvalsPath),
    audit: new AuditLog(config.auditPath),
  };
}
export type Runtime = ReturnType<typeof createRuntime>;
