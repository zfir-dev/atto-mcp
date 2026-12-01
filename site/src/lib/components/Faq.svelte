<script lang="ts">
	import { Accordion, AccordionItem } from 'flowbite-svelte';

	const faqs = [
		{ q: 'Does my data leave my computer?', a: 'No. The log is a SQLite file on your machine. Atto only sends something out if you set up alerts, and secrets are hidden before anything is stored or sent.' },
		{ q: 'Which agents does it work with?', a: 'Any MCP client: Claude Desktop, Cursor and others. Local agents talk to Atto over stdio; agents on other machines can use its HTTP mode, which needs a bearer token.' },
		{ q: 'Will it slow my agent down?', a: 'Barely. Atto adds a few milliseconds per call to write the log. Alerts are sent in the background and never hold up or break a tool call.' },
		{ q: 'Can everything be undone?', a: 'No. Atto can undo calls where you told it the opposite tool, and file changes it saved a copy of first. Some things, like a sent email or moved money, can’t be undone, and Atto says so instead of pretending.' },
		{ q: 'Could the agent hide what it did?', a: 'Every entry is chained to the one before it with a hash, and Atto keeps the latest hash outside the log. atto-mcp verify catches edited, deleted or truncated entries.' },
		{ q: 'Do block rules stop me from undoing something?', a: 'No. Rules are for the agent. Undo is always done by a person, so a "deny *delete*" rule won’t stop you from undoing a note the agent created.' },
		{ q: 'Is it free?', a: 'Yes. Atto is open source under the MIT license.' }
	];
</script>

<section id="faq" class="scroll-mt-20 bg-gray-50 dark:bg-gray-800/50">
	<div class="mx-auto max-w-3xl px-4 py-16 sm:py-20">
		<h2 class="mb-10 text-center text-3xl font-bold tracking-tight text-gray-900 dark:text-white">Questions</h2>
		<Accordion>
			{#each faqs as item (item.q)}
				<AccordionItem>
					{#snippet header()}{item.q}{/snippet}
					<p class="text-gray-600 dark:text-gray-400">{item.a}</p>
				</AccordionItem>
			{/each}
		</Accordion>
	</div>
</section>
