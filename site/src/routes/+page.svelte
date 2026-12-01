<script lang="ts">
	import SiteHeader from '#lib/components/SiteHeader.svelte';
	import Hero from '#lib/components/Hero.svelte';
	import Features from '#lib/components/Features.svelte';
	import HowItWorks from '#lib/components/HowItWorks.svelte';
	import Screenshots from '#lib/components/Screenshots.svelte';
	import QuickStart from '#lib/components/QuickStart.svelte';
	import Faq from '#lib/components/Faq.svelte';
	import SiteFooter from '#lib/components/SiteFooter.svelte';
</script>

<svelte:head>
	<title>Atto: a security camera with a rewind button for your AI agent</title>
	<meta name="description" content="Atto (atto-mcp) logs every tool call your AI agent makes in a tamper-evident log, blocks or holds risky calls for approval, hides secrets, and lets you undo the bad part." />
	<meta property="og:title" content="Atto: a security camera with a rewind button for your AI agent" />
	<meta property="og:description" content="Log, block, approve and undo what your AI agent does. Open source MCP proxy: npx -y atto-mcp init" />
</svelte:head>

<div class="min-h-screen bg-white text-gray-900 dark:bg-gray-900 dark:text-white">
	<SiteHeader />
	<main>
		<Hero />
		<Features />
		<HowItWorks />
		<Screenshots />
		<QuickStart />
		<Faq />
	</main>
	<SiteFooter />
</div>
