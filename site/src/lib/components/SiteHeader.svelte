<script lang="ts">
	import { DarkMode, Navbar, NavBrand, NavHamburger, NavLi, NavUl } from 'flowbite-svelte';
	import { GithubSolid } from 'flowbite-svelte-icons';
	import logo from '#lib/assets/favicon.svg';
	import { repoUrl } from '#lib/content.js';

	const links = [
		{ href: '#features', label: 'What it does' },
		{ href: '#how-it-works', label: 'How it works' },
		{ href: '#screenshots', label: 'Screenshots' },
		{ href: '#quick-start', label: 'Quick start' },
		{ href: '#faq', label: 'FAQ' }
	];
</script>

<header class="sticky top-0 z-40 border-b border-gray-200 bg-white/90 backdrop-blur dark:border-gray-800 dark:bg-gray-900/90">
	<Navbar class="mx-auto max-w-6xl bg-transparent dark:bg-transparent">
		<NavBrand href="/">
			<img src={logo} alt="" class="me-2 h-7 w-7" />
			<span class="text-xl font-semibold whitespace-nowrap text-gray-900 dark:text-white">Atto</span>
		</NavBrand>
		<div class="flex items-center gap-1 md:order-2">
			<a href={repoUrl} class="rounded-lg p-2.5 text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700" aria-label="Atto on GitHub">
				<GithubSolid class="h-5 w-5" />
			</a>
			<DarkMode />
			<NavHamburger />
		</div>
		<NavUl>
			{#each links as link (link.href)}
				<NavLi href={link.href}>{link.label}</NavLi>
			{/each}
		</NavUl>
	</Navbar>
</header>
