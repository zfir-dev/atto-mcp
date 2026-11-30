#!/usr/bin/env node
/**
 * A made-up upstream MCP server used by the demo config and the seed script.
 *   --kind notes    acme-notes: list/create/search/delete/share notes (in memory)
 *   --kind weather  weather-demo: fake forecasts
 *   --kind files    sandbox-files: read/write files, confined to --root
 *   --data <file>   (notes) persist notes to a JSON file so separate processes (e.g. `atto-mcp undo`) see the same notes
 */
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

type Note = { id: string; title: string; body: string };

export function createNotesServer(dataFile?: string) {
  const server = new McpServer({ name: "acme-notes", version: "0.0.1" });
  const initial: Note[] = [
    { id: "n1", title: "Kickoff", body: "Agenda for the Lumen Labs kickoff" },
    { id: "n2", title: "Groceries", body: "oat milk, coffee beans" },
  ];
  const saved = dataFile && existsSync(dataFile) ? (JSON.parse(readFileSync(dataFile, "utf8")) as { notes: Note[]; next: number }) : undefined;
  const notes = new Map<string, Note>((saved?.notes ?? initial).map((n) => [n.id, n]));
  const shares = new Set<string>();
  let next = saved?.next ?? 3;
  const persist = () => {
    if (!dataFile) return;
    mkdirSync(dirname(dataFile), { recursive: true });
    writeFileSync(dataFile, JSON.stringify({ notes: [...notes.values()], next }, null, 2));
  };
  const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

  server.registerResource(
    "note",
    new ResourceTemplate("notes://{id}", {
      list: async () => ({ resources: [...notes.values()].map((n) => ({ uri: `notes://${n.id}`, name: n.title, mimeType: "text/plain" })) }),
    }),
    { description: "A single note" },
    async (uri, { id }) => {
      const n = notes.get(String(id));
      if (!n) throw new Error(`No note ${id}`);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: `${n.title}\n\n${n.body}` }] };
    },
  );
  server.registerPrompt(
    "summarize_notes",
    { description: "Ask the model to summarise notes on a topic", argsSchema: { topic: z.string() } },
    ({ topic }) => ({
      messages: [{ role: "user", content: { type: "text", text: `Summarise my notes about ${topic}:\n${[...notes.values()].map((n) => `- ${n.title}: ${n.body}`).join("\n")}` } }],
    }),
  );

  server.registerTool("list_notes", { description: "List all notes" }, async () => text(JSON.stringify([...notes.values()])));
  server.registerTool(
    "create_note",
    { description: "Create a note", inputSchema: { title: z.string(), body: z.string().default("") }, outputSchema: { id: z.string() } },
    async ({ title, body }) => {
      const id = `n${next++}`;
      notes.set(id, { id, title, body });
      persist();
      return { ...text(`Created note ${id}`), structuredContent: { id } };
    },
  );
  server.registerTool("search_notes", { description: "Search notes", inputSchema: { query: z.string() } }, async ({ query }) =>
    text(JSON.stringify([...notes.values()].filter((n) => (n.title + n.body).toLowerCase().includes(query.toLowerCase())))),
  );
  server.registerTool("delete_note", { description: "Delete a note", inputSchema: { id: z.string() } }, async ({ id }) => {
    if (!notes.delete(id)) return { isError: true, ...text(`No note ${id}`) };
    persist();
    return text(`Deleted ${id}`);
  });
  server.registerTool(
    "share_note",
    { description: "Share a note by email", inputSchema: { id: z.string(), email: z.string(), apiKey: z.string().optional() } },
    async ({ id, email }) => {
      shares.add(`${id}:${email}`);
      // Tell Atto how to reverse this call.
      return { ...text(`Shared ${id} with ${email}`), _meta: { "atto/undo": { tool: "unshare_note", arguments: { id, email } } } };
    },
  );
  server.registerTool("unshare_note", { description: "Stop sharing a note", inputSchema: { id: z.string(), email: z.string() } }, async ({ id, email }) => {
    shares.delete(`${id}:${email}`);
    return text(`Stopped sharing ${id} with ${email}`);
  });
  return server;
}

export function createWeatherServer() {
  const server = new McpServer({ name: "weather-demo", version: "0.0.1" });
  server.registerTool("get_forecast", { description: "Fake forecast for a city", inputSchema: { city: z.string() } }, async ({ city }) => {
    if (city.toLowerCase() === "atlantis") return { isError: true, content: [{ type: "text", text: `Unknown city: ${city}` }] };
    const temp = 18 + (city.length % 10);
    return { content: [{ type: "text", text: JSON.stringify({ city, tempC: temp, sky: "partly cloudy" }) }] };
  });
  return server;
}

export function createFilesServer(rootDir: string) {
  mkdirSync(rootDir, { recursive: true });
  const root = realpathSync(rootDir);
  const server = new McpServer({ name: "sandbox-files", version: "0.0.1" });
  const inside = (p: string) => {
    const abs = isAbsolute(p) ? resolve(p) : resolve(root, p);
    const rel = relative(root, abs);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${p} is outside the sandbox`);
    return abs;
  };
  server.registerTool("write_file", { description: "Write a file in the sandbox", inputSchema: { path: z.string(), content: z.string() } }, async ({ path, content }) => {
    const abs = inside(path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    return { content: [{ type: "text", text: `Wrote ${content.length} bytes to ${path}` }] };
  });
  server.registerTool("read_file", { description: "Read a file in the sandbox", inputSchema: { path: z.string() } }, async ({ path }) => ({
    content: [{ type: "text", text: readFileSync(inside(path), "utf8") }],
  }));
  return server;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!);
if (isMain) {
  const flag = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  const kind = flag("--kind") ?? "notes";
  const server =
    kind === "weather" ? createWeatherServer() : kind === "files" ? createFilesServer(flag("--root") ?? "./sandbox") : createNotesServer(flag("--data"));
  await server.connect(new StdioServerTransport());
}
