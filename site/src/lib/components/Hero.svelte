<script lang="ts">
	import { Badge, Button, Clipboard } from 'flowbite-svelte';
	import { ArrowRightOutline, CheckOutline, ClipboardOutline, GithubSolid } from 'flowbite-svelte-icons';
	import { initCommand, repoUrl } from '#lib/content.js';

	let copied = $state(false);
</script>

<section class="bg-white dark:bg-gray-900">
	<div class="mx-auto max-w-4xl px-4 py-16 text-center sm:py-24">
		<Badge large color="primary" class="mb-6">Open source · MIT · on npm</Badge>
		<h1 class="mb-6 text-4xl font-extrabold tracking-tight text-gray-900 sm:text-5xl lg:text-6xl dark:text-white">
			A security camera with a rewind button for your AI agent.
		</h1>
		<p class="mx-auto mb-10 max-w-2xl text-lg text-gray-600 sm:text-xl dark:text-gray-400">
			Atto sits between your AI agent and its tools. It writes down every action, stops the risky ones before they happen, and lets you undo what went wrong.
		</p>

		<div class="mx-auto mb-8 flex max-w-md items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 py-2 ps-4 pe-2 font-mono text-sm text-gray-900 sm:text-base dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100">
			<span class="min-w-0 truncate"><span class="select-none text-gray-400">$&nbsp;</span>{initCommand}</span>
			<Clipboard value={initCommand} bind:success={copied} size="sm" color="primary" aria-label="Copy the install command">
				{#if copied}<CheckOutline class="me-1.5 h-4 w-4" />Copied{:else}<ClipboardOutline class="me-1.5 h-4 w-4" />Copy{/if}
			</Clipboard>
		</div>

		<div class="flex flex-col justify-center gap-3 sm:flex-row">
			<Button href="#quick-start" size="lg">Get started<ArrowRightOutline class="ms-2 h-5 w-5" /></Button>
			<Button href={repoUrl} size="lg" color="alternative"><GithubSolid class="me-2 h-5 w-5" />View on GitHub</Button>
		</div>
		<p class="mt-6 text-sm text-gray-500 dark:text-gray-400">Works with Claude Desktop, Cursor and any other MCP client. Needs Node.js 22.13 or newer.</p>
	</div>
</section>
