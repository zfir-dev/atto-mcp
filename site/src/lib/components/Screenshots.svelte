<script lang="ts">
	import { asset } from '$app/paths';

	// Taken from the real dashboard with made-up demo data (atto-mcp seed-demo).
	const shots = [
		{ file: 'screenshots/dashboard-actions.png', w: 1400, h: 1741, title: 'Every action in one list', text: 'Who did what, on which server, and whether it went through, was blocked or was rejected.' },
		{ file: 'screenshots/dashboard-entry-detail.png', w: 1400, h: 1000, title: 'The details of one call', text: 'Arguments, result or error, and proof that the entry matches its place in the chain.' },
		{ file: 'screenshots/undo-confirm.png', w: 1400, h: 1500, title: 'Undo, with a clear preview', text: 'Atto shows exactly which tool it will call to reverse the action, and waits for you to confirm.' },
		{ file: 'screenshots/approve-confirm.png', w: 860, h: 1000, title: 'Approve from your phone', text: 'Alerts carry a one-time, expiring link. Secrets in the request are already hidden.' }
	] as const;
</script>

<section id="screenshots" class="scroll-mt-20 bg-gray-50 dark:bg-gray-800/50">
	<div class="mx-auto max-w-6xl px-4 py-16 sm:py-20">
		<div class="mx-auto mb-12 max-w-2xl text-center">
			<h2 class="mb-4 text-3xl font-bold tracking-tight text-gray-900 dark:text-white">See it in action</h2>
			<p class="text-lg text-gray-600 dark:text-gray-400">The dashboard comes with Atto. Run <code class="whitespace-nowrap">npx -y atto-mcp ui</code> and open it in your browser.</p>
		</div>
		<div class="grid grid-cols-1 gap-8 md:grid-cols-2">
			{#each shots as shot (shot.file)}
				<figure class="flex min-w-0 flex-col overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
					<a href={asset(shot.file)} class="block h-72 overflow-hidden border-b border-gray-200 bg-gray-100 sm:h-80 dark:border-gray-700 dark:bg-gray-900" aria-label="Open full screenshot: {shot.title}">
						<img src={asset(shot.file)} alt="Atto dashboard: {shot.title}" width={shot.w} height={shot.h} loading="lazy" class="h-full w-full object-cover object-top" />
					</a>
					<figcaption class="p-5">
						<h3 class="mb-1 font-semibold text-gray-900 dark:text-white">{shot.title}</h3>
						<p class="text-gray-600 dark:text-gray-400">{shot.text}</p>
					</figcaption>
				</figure>
			{/each}
		</div>
	</div>
</section>
