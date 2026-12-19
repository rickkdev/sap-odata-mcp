import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { httpConfig } from './config.js';
import { createMcpHttp } from './http.js';
import { createMcp } from './mcp.js';
import { createRuntime } from './runtime.js';

try {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] !== undefined && !['stdio', 'http'].includes(args[0]))) {
    throw new Error('Usage: node dist/main.js [stdio|http]');
  }
  const runtime = createRuntime();
  if (args[0] === 'http') {
    const { token, host, port } = httpConfig();
    const server = createMcpHttp(runtime, token);
    server.on('error', (err) => { console.error(err.message); process.exitCode = 1; });
    server.listen(port, host, () => console.error(`MCP HTTP listening on ${host}:${port}/mcp`));
  } else {
    await createMcp(runtime).connect(new StdioServerTransport());
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Server initialization failed');
  process.exitCode = 1;
}
