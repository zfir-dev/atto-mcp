// Text and snippets shared by the landing page sections. Made-up names only.

export const repoUrl = 'https://github.com/zfir-dev/atto-mcp';
export const npmUrl = 'https://www.npmjs.com/package/atto-mcp';
export const docsUrl = `${repoUrl}/blob/main/docs/reference.md`;
export const licenseUrl = `${repoUrl}/blob/main/LICENSE`;

export const initCommand = 'npx -y atto-mcp init';
export const uiCommand = 'npx -y atto-mcp ui --config ./atto.config.json';

export const mcpServersSnippet = `{
  "mcpServers": {
    "atto-mcp": {
      "command": "npx",
      "args": ["-y", "atto-mcp", "proxy", "--config", "/home/rowan/atto/atto.config.json"]
    }
  }
}`;

export const configSnippet = `{
  "db": "./atto.db",
  "upstreams": {
    "acme-notes": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@example/notes-mcp"],
      "env": { "NOTES_TOKEN": "\${NOTES_TOKEN}" }
    }
  },
  "rules": [
    { "match": "*delete*", "action": "deny" },
    { "match": "send_*", "action": "require-approval" }
  ],
  "undo": {
    "inverses": {
      "create_note": { "tool": "delete_note", "args": { "id": "{{result.structuredContent.id}}" } }
    }
  }
}`;
