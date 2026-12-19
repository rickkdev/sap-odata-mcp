import { userInfo } from 'node:os';
import { createRuntime } from './runtime.js';

try {
  const [command, id, ...rest] = process.argv.slice(2);
  const { approvals, audit, policy, sap } = createRuntime();
  if (command === 'list' && !id) {
    const requests = await approvals.list();
    console.log(JSON.stringify(requests.map(({ id, actor, status, operation, createdAt }) =>
      ({ id, actor, status, kind: operation.kind, createdAt })), null, 2));
  } else if (command === 'show' && id && !rest.length) {
    console.log(JSON.stringify(await approvals.get(id), null, 2));
  } else if ((command === 'approve' || command === 'reject') && id && !rest.length) {
    const status = await approvals.decide(id, command, `operator:${userInfo().username}`, policy, sap, audit);
    console.log(JSON.stringify({ id, status }));
    if (status === 'failed') {
      console.error('SAP write was not confirmed; reconcile upstream before submitting another request.');
      process.exitCode = 1;
    }
  } else {
    throw new Error('Usage: npm run approvals -- list | show ID | approve ID | reject ID');
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Approval command failed');
  process.exitCode = 1;
}
