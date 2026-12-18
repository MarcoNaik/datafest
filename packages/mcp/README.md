# @datafest/mcp

Model Context Protocol stdio and Streamable HTTP server exposing 67 core DataFest analytics tools and 2 optional host-account tools.

## Exports

- `@datafest/mcp`: re-exports guardrails, tool definitions, and server factories.
- `@datafest/mcp/server`: `createDataFestMcpServer` and `createMcpHttpExecutor`.
- `@datafest/mcp/tools`: `buildDataFestTools` and `executeDataFestTool`.
- Binary `datafest-mcp`: stdio MCP server reading `DATAFEST_API_URL`, `DATAFEST_TOKEN`, and `DATAFEST_WEBSITE_ID`.

## Usage

```ts
import { createMcpHttpExecutor } from "@datafest/mcp/server";

const mcpExecutor = createMcpHttpExecutor({
  handler,
  store,
  auth,
  userBridge,
  publicBaseUrl: "http://localhost:3000",
});
```

Run over stdio: `bunx datafest-mcp --url http://localhost:3000 --token "$DATAFEST_TOKEN"`.
