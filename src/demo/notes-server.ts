#!/usr/bin/env node
/**
 * A made-up upstream MCP server used by the demo config and the seed script.
 *   --kind notes    acme-notes: list/create/search/delete/share notes (in memory)
 *   --kind weather  weather-demo: fake forecasts
 */
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export function createNotesServer() {
  const server = new McpServer({ name: "acme-notes", version: "0.0.1" });
  const notes = new Map<string, { id: string; title: string; body: string }>([
    ["n1", { id: "n1", title: "Kickoff", body: "Agenda for the Lumen Labs kickoff" }],
    ["n2", { id: "n2", title: "Groceries", body: "oat milk, coffee beans" }],
  ]);
  let next = 3;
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
    { description: "Create a note", inputSchema: { title: z.string(), body: z.string().default("") } },
    async ({ title, body }) => {
      const id = `n${next++}`;
      notes.set(id, { id, title, body });
      return text(`Created note ${id}`);
    },
  );
  server.registerTool("search_notes", { description: "Search notes", inputSchema: { query: z.string() } }, async ({ query }) =>
    text(JSON.stringify([...notes.values()].filter((n) => (n.title + n.body).toLowerCase().includes(query.toLowerCase())))),
  );
  server.registerTool("delete_note", { description: "Delete a note", inputSchema: { id: z.string() } }, async ({ id }) => {
    if (!notes.delete(id)) return { isError: true, ...text(`No note ${id}`) };
    return text(`Deleted ${id}`);
  });
  server.registerTool(
    "share_note",
    { description: "Share a note by email", inputSchema: { id: z.string(), email: z.string(), apiKey: z.string().optional() } },
    async ({ id, email }) => text(`Shared ${id} with ${email}`),
  );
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

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!);
if (isMain) {
  const kind = process.argv.includes("--kind") ? process.argv[process.argv.indexOf("--kind") + 1] : "notes";
  const server = kind === "weather" ? createWeatherServer() : createNotesServer();
  await server.connect(new StdioServerTransport());
}
