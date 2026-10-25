import type { Express } from "express";

/** Keep the anonymous directory separate from account OAuth discovery and sign-in. */
export function installChatGptDiscovery(app: Express, mcpPath: string): void {
  for (const path of [
    `/.well-known/oauth-authorization-server${mcpPath}`,
    `${mcpPath}/.well-known/oauth-authorization-server`,
    `/.well-known/oauth-protected-resource${mcpPath}`,
    `${mcpPath}/.well-known/oauth-protected-resource`,
  ]) {
    app.get(path, (_req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");
      res.status(404).type("text/plain").send("Not found");
    });
  }
}
