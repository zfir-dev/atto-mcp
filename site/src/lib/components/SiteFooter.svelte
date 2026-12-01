<script lang="ts">
	import { Footer, FooterLink, FooterLinkGroup } from 'flowbite-svelte';
	import { docsUrl, licenseUrl, npmUrl, repoUrl } from '#lib/content.js';
	import logo from '#lib/assets/favicon.svg';
</script>

<Footer class="rounded-none border-t border-gray-200 bg-white shadow-none dark:border-gray-800 dark:bg-gray-900">
	<div class="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-4 px-4 py-6 sm:flex-row">
		<div class="flex items-center gap-2">
			<img src={logo} alt="" class="h-6 w-6" />
			<span class="text-sm text-gray-500 dark:text-gray-400">© 2026 Zafir Sk Heerah · Atto is open source under the <a href={licenseUrl} class="hover:underline">MIT license</a></span>
		</div>
		<FooterLinkGroup class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-gray-500 dark:text-gray-400">
			<FooterLink href={repoUrl}>GitHub</FooterLink>
			<FooterLink href={npmUrl}>npm</FooterLink>
			<FooterLink href={docsUrl}>Docs</FooterLink>
			<FooterLink href={licenseUrl}>MIT License</FooterLink>
		</FooterLinkGroup>
	</div>
</Footer>
