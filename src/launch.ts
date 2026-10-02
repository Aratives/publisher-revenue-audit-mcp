import { createAuditHttpServer } from "./http.js";
import { startMcpHttpServer } from "./mcp/http.js";

// One entry, two roles, so a single repo can back two Railway services that share one
// start command (`node dist/launch.js`, set in .railway/railway.ts):
//   - the hosted MCP server   → set MCP_SERVER=1
//   - the private audit backend → leave MCP_SERVER unset (default; behavior unchanged)
// Importing the modules does not start anything (their run-directly guards check argv[1]).
if (process.env.MCP_SERVER) {
  startMcpHttpServer();
} else {
  const port = Number(process.env.PORT ?? 3000);
  createAuditHttpServer().listen(port, () => {
    process.stderr.write(`Sulvo audit HTTP backend listening on port ${port}\n`);
  });
}
