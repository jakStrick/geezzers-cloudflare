// /post/<slug> — serves the post page and fills in the title and share-preview
// tags so links look right in search results, email and messaging apps.

export async function onRequestGet({ request, env, params }) {
	const url = new URL(request.url);
	const slug = String(params.slug || "");

	let post = null;
	if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && env.DB) {
		post = await env.DB.prepare(
			`SELECT title, excerpt, thumbnail_key FROM posts WHERE slug = ? AND status = 'published'`
		)
			.bind(slug)
			.first();
	}

	if (!post) {
		const missing = await env.ASSETS.fetch(new URL("/404", url));
		return new Response(missing.body, { status: 404, headers: missing.headers });
	}

	const page = await env.ASSETS.fetch(new URL("/post", url));
	const siteName = env.SITE_NAME || "The Geezzers' Gazzette";
	const description = post.excerpt || `A video discussion from ${siteName}.`;
	const setContent = (value) => ({
		element(element) {
			element.setAttribute("content", value);
		},
	});

	let rewriter = new HTMLRewriter()
		.on("title", {
			element(element) {
				element.setInnerContent(`${post.title} | ${siteName}`);
			},
		})
		.on('meta[name="description"]', setContent(description))
		.on('meta[property="og:title"]', setContent(post.title))
		.on('meta[property="og:description"]', setContent(description))
		.on('meta[property="og:url"]', setContent(`${url.origin}/post/${slug}`));
	if (post.thumbnail_key) {
		rewriter = rewriter.on(
			'meta[property="og:image"]',
			setContent(`${url.origin}/media/${post.thumbnail_key}`)
		);
	}
	return rewriter.transform(page);
}
