const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');

const server = new McpServer({ name: 'drops-resource-fixture', version: '1.0.0' });
for (const name of ['manual', 'private', 'other']) {
  server.registerResource(name, `docs://${name}`, { mimeType: 'text/plain' }, async (uri) => ({
    contents: [{ uri: uri.href, text: name === 'manual' ? 'a'.repeat(70000) : name }],
  }));
}
server.connect(new StdioServerTransport());
