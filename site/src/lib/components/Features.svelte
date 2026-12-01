<script lang="ts">
	import { Card } from 'flowbite-svelte';
	import { BanOutline, BellRingOutline, EyeOutline, EyeSlashOutline, ShieldCheckOutline, UndoOutline } from 'flowbite-svelte-icons';

	const features = [
		{
			icon: EyeOutline,
			title: 'Every action, written down',
			text: 'Each tool call your agent makes is saved with its arguments, result, time and how long it took. Resources and prompts too.'
		},
		{
			icon: ShieldCheckOutline,
			title: "A log that can't be quietly edited",
			text: 'Every entry is linked to the one before it with a hash. If anyone changes or deletes an entry, atto-mcp verify points at it.'
		},
		{
			icon: BanOutline,
			title: 'Block it, or ask you first',
			text: 'Simple rules like "deny *delete*" or "ask before send_*". Approve or reject from the dashboard, or from a link on your phone.'
		},
		{
			icon: EyeSlashOutline,
			title: 'Secrets stay secret',
			text: 'Tokens, passwords and API keys are swapped for [REDACTED] before anything is stored.'
		},
		{
			icon: UndoOutline,
			title: 'Replay and undo',
			text: 'Re-run a call, or reverse it: Atto runs the opposite tool (create_note → delete_note) or puts back the file it saved before the agent changed it.'
		},
		{
			icon: BellRingOutline,
			title: 'Get a ping',
			text: 'Slack, Discord, ntfy, any webhook, or email through your own mail account when something is blocked or waiting for you.'
		}
	];
</script>

<section id="features" class="scroll-mt-20 bg-gray-50 dark:bg-gray-800/50">
	<div class="mx-auto max-w-6xl px-4 py-16 sm:py-20">
		<div class="mx-auto mb-12 max-w-2xl text-center">
			<h2 class="mb-4 text-3xl font-bold tracking-tight text-gray-900 dark:text-white">What it does</h2>
			<p class="text-lg text-gray-600 dark:text-gray-400">
				Agents are useful because they can change real things. When something goes wrong, you want to know exactly what happened and put it back.
			</p>
		</div>
		<div class="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
			{#each features as f (f.title)}
				<Card class="max-w-none p-6">
					<div class="mb-4 flex h-11 w-11 items-center justify-center rounded-lg bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300">
						<f.icon class="h-6 w-6" />
					</div>
					<h3 class="mb-2 text-lg font-semibold text-gray-900 dark:text-white">{f.title}</h3>
					<p class="text-gray-600 dark:text-gray-400">{f.text}</p>
				</Card>
			{/each}
		</div>
	</div>
</section>
