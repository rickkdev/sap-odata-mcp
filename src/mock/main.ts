import { mockConfig } from '../config.js';
import { createMockSap } from './server.js';

const { host, port } = mockConfig();
const server = createMockSap();
server.on('error', (err) => { console.error(err.message); process.exitCode = 1; });
server.listen(port, host, () => console.error(`Mock SAP OData listening on ${host}:${port}`));
