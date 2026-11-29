// Home page: the latest video up top, earlier videos in a grid below.

import { h, api, formatDate, formatDuration, plural } from "./site.js?v=2";

function thumbnail(post, className) {
	const duration = formatDuration(post.duration_seconds);
	return h(
		"a",
		{ class: `video-thumb ${className || ""}`, href: `/post/${post.slug}`, "aria-label": `Watch: ${post.title}` },
		post.thumbnail_url
			? h("img", { src: post.thumbnail_url, alt: "", loading: "lazy" })
			: h("span", { class: "video-thumb-blank" }),
		h("span", { class: "play-badge", "aria-hidden": "true" }),
		duration && h("span", { class: "video-duration" }, duration)
	);
}

function meta(post) {
	return h(
		"div",
		{ class: "article-meta" },
		h("span", null, formatDate(post.published_at)),
		post.category && h("span", { class: "article-category" }, post.category)
	);
}

function discussionLine(post) {
	return post.comment_count
		? `${plural(post.comment_count, "sourced comment")} in the discussion`
		: "Be the first to add a sourced comment";
}

function featured(post) {
	return h(
		"article",
		{ class: "video-feature" },
		thumbnail(post, "video-thumb-large"),
		h(
			"div",
			{ class: "video-feature-body" },
			h("span", { class: "featured-badge" }, "Latest video"),
			h("h2", null, h("a", { href: `/post/${post.slug}` }, post.title)),
			meta(post),
			post.excerpt && h("p", null, post.excerpt),
			h("a", { class: "read-more", href: `/post/${post.slug}` }, "Watch and join the discussion"),
			h("p", { class: "discussion-line" }, discussionLine(post))
		)
	);
}

function card(post) {
	return h(
		"article",
		{ class: "video-card" },
		thumbnail(post),
		h(
			"div",
			{ class: "video-card-body" },
			meta(post),
			h("h3", null, h("a", { href: `/post/${post.slug}` }, post.title)),
			post.excerpt && h("p", null, post.excerpt),
			h("p", { class: "discussion-line" }, discussionLine(post))
		)
	);
}

async function loadPosts() {
	const status = document.getElementById("posts-status");
	try {
		const { posts } = await api("/posts");
		if (!posts.length) {
			status.textContent =
				"The first video is on its way. Check back soon.";
			return;
		}
		status.hidden = true;
		document.getElementById("latest-post").append(featured(posts[0]));
		if (posts.length > 1) {
			document.getElementById("video-grid").append(...posts.slice(1).map(card));
			document.getElementById("earlier-posts").hidden = false;
		}
	} catch (error) {
		status.classList.add("status-error");
		status.textContent = `The videos could not be loaded. ${error.message}`;
	}
}

loadPosts();
