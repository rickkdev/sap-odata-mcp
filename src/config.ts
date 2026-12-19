import { userInfo } from 'node:os';
import { entityNames, sandboxPath, sandboxWritePaths, type Entity } from './entities.js';
import { z } from 'zod';

const versionSchema = z.enum(['v2', 'v4']);
const portSchema = z.coerce.number().int().min(1).max(65535);
export type Version = z.output<typeof versionSchema>;

function safePath(path: string): string {
  if (!/^\/[A-Za-z0-9_./-]+$/.test(path) || path.startsWith('//') ||
      path.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new Error('SAP route must be an absolute path on the configured SAP origin');
  }
  return path;
}

export function sapConfig(env = process.env) {
  const base = new URL(env.SAP_BASE_URL ?? 'http://127.0.0.1:3001');
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash) {
    throw new Error('SAP_BASE_URL must be an HTTP(S) origin without credentials or a path');
  }
  const sandbox = env.SAP_SANDBOX === '1';
  const version = versionSchema.parse(env.SAP_ODATA_VERSION ?? 'v2');
  const token = env.SAP_BEARER_TOKEN;
  const { SAP_USERNAME: user, SAP_PASSWORD: password } = env;
  if ((user && !password) || (password && !user) || (token && user)) {
    throw new Error('Configure either SAP_BEARER_TOKEN or both SAP_USERNAME and SAP_PASSWORD');
  }
  const authorization = token ? `Bearer ${token}` :
    user ? `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` : undefined;
  if (authorization && base.protocol !== 'https:') throw new Error('SAP credentials require HTTPS');

  const reads = Object.fromEntries(entityNames.map((entity) => {
    const key = `SAP_${entity.toUpperCase()}`;
    const protocol = versionSchema.parse(env[`${key}_VERSION`] ?? version);
    return [entity, {
      path: safePath(env[`${key}_PATH`] ?? sandboxPath(entity, protocol)),
      version: protocol,
    }];
  })) as Record<Entity, { path: string; version: Version }>;
  const draft = env.SAP_WRITE_DRAFT_PATH ?? (sandbox ? sandboxWritePaths.draft : undefined);
  const status = env.SAP_WRITE_STATUS_PATH ?? (sandbox ? sandboxWritePaths.status : undefined);
  const csrf = env.SAP_CSRF_PATH ?? (sandbox ? '/sandbox/csrf' : undefined);
  if ((draft || status) && !csrf) throw new Error('Configured writes require SAP_CSRF_PATH');
  return {
    base,
    reads,
    writes: { draft: draft ? safePath(draft) : undefined, status: status ? safePath(status) : undefined },
    csrf: csrf ? safePath(csrf) : undefined,
    authorization,
  };
}

export function runtimeConfig(env = process.env) {
  return {
    policyPath: env.POLICY_PATH ?? 'policy.yaml',
    auditPath: env.AUDIT_LOG_PATH ?? 'var/audit.jsonl',
    approvalsPath: env.APPROVALS_DIR ?? 'var/approvals',
    actor: env.MCP_ACTOR ?? `local:${userInfo().username}`,
  };
}

export function httpConfig(env = process.env) {
  const token = z.string().regex(/^[A-Za-z0-9._~-]{24,}$/).parse(env.MCP_HTTP_TOKEN);
  return {
    token,
    host: env.MCP_HTTP_HOST ?? '127.0.0.1',
    port: portSchema.parse(env.MCP_HTTP_PORT ?? '3000'),
  };
}

export function mockConfig(env = process.env) {
  return {
    host: env.MOCK_HOST ?? '127.0.0.1',
    port: portSchema.parse(env.MOCK_PORT ?? '3001'),
  };
}
