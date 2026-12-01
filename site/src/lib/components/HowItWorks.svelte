<script lang="ts">
	import { initCommand } from '#lib/content.js';

	const steps = [
		{ title: 'Make a config', text: 'Run the command below in the folder where you want to keep Atto’s settings and log. It writes a starter atto.config.json.', code: initCommand },
		{ title: 'Point your agent at Atto', text: 'Paste the lines init prints into Claude Desktop or Cursor. The agent sees the same tools as before. It just goes through Atto now.', code: 'npx -y atto-mcp proxy' },
		{ title: 'Watch, and rewind', text: 'Open the dashboard to see every action, approve the ones that wait for you, and undo the bad part.', code: 'npx -y atto-mcp ui' }
	];
</script>

<section id="how-it-works" class="scroll-mt-20 bg-white dark:bg-gray-900">
	<div class="mx-auto max-w-6xl px-4 py-16 sm:py-20">
		<h2 class="mb-12 text-center text-3xl font-bold tracking-tight text-gray-900 dark:text-white">How it works</h2>
		<ol class="grid grid-cols-1 gap-8 md:grid-cols-3">
			{#each steps as step, i (step.title)}
				<li class="flex min-w-0 flex-col">
					<span class="mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-primary-600 font-bold text-white">{i + 1}</span>
					<h3 class="mb-2 text-xl font-semibold text-gray-900 dark:text-white">{step.title}</h3>
					<p class="mb-4 grow text-gray-600 dark:text-gray-400">{step.text}</p>
					<code class="block overflow-x-auto rounded-lg bg-gray-100 px-3 py-2 text-sm whitespace-nowrap text-gray-800 dark:bg-gray-800 dark:text-gray-200">{step.code}</code>
				</li>
			{/each}
		</ol>
	</div>
</section>
