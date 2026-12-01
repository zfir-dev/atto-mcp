<script lang="ts">
	import CodeBlock from './CodeBlock.svelte';
	import { configSnippet, docsUrl, initCommand, mcpServersSnippet, uiCommand } from '#lib/content.js';
</script>

<section id="quick-start" class="scroll-mt-20 bg-gray-50 dark:bg-gray-800/50">
	<div class="mx-auto max-w-3xl px-4 py-16 sm:py-20">
		<h2 class="mb-4 text-center text-3xl font-bold tracking-tight text-gray-900 dark:text-white">Quick start</h2>
		<p class="mb-10 text-center text-lg text-gray-600 dark:text-gray-400">Nothing to install first: <code>npx</code> fetches Atto the first time you run it.</p>

		<div class="space-y-8">
			<div>
				<h3 class="mb-3 font-semibold text-gray-900 dark:text-white">1. Make a starter config</h3>
				<CodeBlock code={initCommand} label="terminal" />
			</div>
			<div>
				<h3 class="mb-1 font-semibold text-gray-900 dark:text-white">2. Add your tools and rules</h3>
				<p class="mb-3 text-gray-600 dark:text-gray-400">Swap the example server for the MCP servers your agent really uses. This one blocks deletes, asks before sending, and knows how to undo a new note:</p>
				<CodeBlock code={configSnippet} label="atto.config.json" lang="json" />
			</div>
			<div>
				<h3 class="mb-1 font-semibold text-gray-900 dark:text-white">3. Point your agent at Atto</h3>
				<p class="mb-3 text-gray-600 dark:text-gray-400">In Claude Desktop (<code>claude_desktop_config.json</code>) or Cursor (<code>~/.cursor/mcp.json</code>), replace your servers with this one entry. <code>init</code> prints it with your real path.</p>
				<CodeBlock code={mcpServersSnippet} label="mcpServers" lang="json" />
			</div>
			<div>
				<h3 class="mb-3 font-semibold text-gray-900 dark:text-white">4. Open the dashboard</h3>
				<CodeBlock code={uiCommand} label="terminal" />
				<p class="mt-3 text-sm text-gray-500 dark:text-gray-400">Then visit http://127.0.0.1:4545. Every option is in the <a class="font-medium text-primary-600 hover:underline dark:text-primary-400" href={docsUrl}>reference docs</a>.</p>
			</div>
		</div>
	</div>
</section>
