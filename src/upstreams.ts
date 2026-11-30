import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { interpolateRecord, type LoadedConfig, type UpstreamConfig } from "./config.js";
import { VERSION } from "./version.js";

export interface UpstreamHandle {
  name: string;
  client: Client;
  close(): Promise<void>;
}

export async function connectUpstream(name: string, spec: UpstreamConfig, baseDir: string): Promise<UpstreamHandle> {
  const client = new Client({ name: "atto-mcp", version: VERSION });
  if (spec.type === "stdio") {
    const transport = new StdioClientTransport({
      command: spec.command,
      args: spec.args,
      env: { ...getDefaultEnvironment(), ...interpolateRecord(spec.env) },
      cwd: spec.cwd ? resolve(baseDir, spec.cwd) : baseDir,
      // Upstream logs go to our stderr; stdout is reserved for MCP.
      stderr: "inherit",
    });
    await client.connect(transport);
  } else {
    const transport = new StreamableHTTPClientTransport(new URL(spec.url), {
      requestInit: { headers: interpolateRecord(spec.headers) ?? {} },
    });
    await client.connect(transport);
  }
  return { name, client, close: () => client.close() };
}

/**
 * Connects every configured upstream. An upstream that fails to start is reported
 * on stderr and skipped, so one broken server does not take the others down.
 */
export async function connectUpstreams(config: LoadedConfig, log: (msg: string) => void = (m) => process.stderr.write(m + "\n")) {
  const handles: UpstreamHandle[] = [];
  for (const [name, spec] of Object.entries(config.upstreams)) {
    try {
      handles.push(await connectUpstream(name, spec, config.baseDir));
    } catch (err) {
      log(`[atto-mcp] could not connect upstream "${name}": ${(err as Error).message}`);
    }
  }
  return handles;
}
