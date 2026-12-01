# atto-mcp landing page

Static landing page for [atto-mcp](https://github.com/zfir-dev/atto-mcp), built with SvelteKit, [Flowbite Svelte](https://flowbite-svelte.com/) and Tailwind CSS.

This folder is separate from the npm package: it has its own `package.json`, and the root package's `files` list doesn't include it.

```sh
cd site
npm install
npm run dev      # http://localhost:5173
npm run build    # static files in site/build/
npm run preview  # serve the build locally
```

`adapter-static` prerenders every page, so `site/build/` can go on any static host.
