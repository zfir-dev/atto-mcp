<script lang="ts">
	import { Clipboard } from 'flowbite-svelte';
	import { CheckOutline, ClipboardOutline } from 'flowbite-svelte-icons';

	let { code, label = '', lang = 'bash' }: { code: string; label?: string; lang?: string } = $props();
	let copied = $state(false);
</script>

<figure class="min-w-0 overflow-hidden rounded-lg border border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800">
	<figcaption class="flex items-center justify-between border-b border-gray-200 px-4 py-2 text-xs font-medium text-gray-500 dark:border-gray-700 dark:text-gray-400">
		<span>{label || lang}</span>
		<Clipboard value={code} bind:success={copied} embedded class="h-8 w-8 p-1.5" aria-label="Copy to clipboard">
			{#if copied}<CheckOutline class="h-4 w-4 text-primary-600 dark:text-primary-400" />{:else}<ClipboardOutline class="h-4 w-4" />{/if}
		</Clipboard>
	</figcaption>
	<pre class="overflow-x-auto p-4 text-sm leading-relaxed text-gray-800 dark:text-gray-200"><code>{code}</code></pre>
</figure>
