// A single video post: player, the Geezzers' sources, and the moderated discussion.

import {
	h, api, formatDate, formatDuration, timeAgo, plural, textToParagraphs, externalLink,
} from "./site.js?v=4";

const slug = decodeURIComponent(location.pathname.replace(/\/$/, "").split("/").pop() || "");
const $ = (id) => document.getElementById(id);

let limits = { commentMin: 100, replyMin: 50, commentMax: 5000, sourcesMax: 5 };
let replyTo = null; // the comment being replied to, if any
let turnstile = { siteKey: null, widgetId: null, token: null };

// ---------- The post ----------
function showPost(post) {
	document.title = `${post.title} | The Geezzers' Gazzette`;
	$("post-title").textContent = post.title;
	if (post.category) {
		$("post-category").textContent = post.category;
		$("post-category").hidden = false;
	}
	const duration = formatDuration(post.duration_seconds);
	$("post-meta").textContent = [formatDate(post.published_at), duration && `${duration} video`]
		.filter(Boolean)
		.join(" | ");

	if (post.video_url) {
		const video = $("post-video");
		if (post.thumbnail_url) video.poster = post.thumbnail_url;
		video.append(h("source", { src: post.video_url, type: post.video_type || "video/mp4" }));
		video.append("Your browser cannot play this video.");
		$("video-frame").hidden = false;
	}

	if (post.excerpt) {
		$("post-excerpt").textContent = post.excerpt;
		$("post-excerpt").hidden = false;
	}
	$("post-content").append(...textToParagraphs(post.content));

	if (post.sources.length) {
		$("post-source-list").append(
			...post.sources.map((source) =>
				h("li", null, externalLink(source.url, source.title), h("span", { class: "source-host" }, source.host))
			)
		);
		$("post-sources").hidden = false;
	}

	$("post-status").hidden = true;
	$("post").hidden = false;
}

// ---------- Comments ----------
function sourceList(sources) {
	return h(
		"div",
		{ class: "cited-sources" },
		h("div", { class: "cited-heading" }, sources.length === 1 ? "Source cited" : "Sources cited"),
		h(
			"ol",
			null,
			sources.map((source) =>
				h(
					"li",
					null,
					externalLink(source.url, source.host || source.url),
					h("span", { class: "cited-note" }, source.note)
				)
			)
		)
	);
}

function commentElement(comment, isReply) {
	const element = h(
		"div",
		{ class: isReply ? "comment comment-reply" : "comment", id: `comment-${comment.id}` },
		h(
			"div",
			{ class: "comment-author" },
			comment.author_name,
			h("span", { class: "comment-time" }, timeAgo(comment.created_at))
		),
		h("div", { class: "comment-body" }, textToParagraphs(comment.content)),
		comment.sources.length ? sourceList(comment.sources) : null,
		h("button", { class: "reply-btn", type: "button", onclick: () => startReply(comment, element) }, "Reply"),
		h("div", { class: "reply-slot" })
	);
	if (!isReply && comment.replies.length) {
		element.append(
			h("div", { class: "replies" }, comment.replies.map((reply) => commentElement(reply, true)))
		);
	}
	return element;
}

async function loadComments() {
	const container = $("comments");
	try {
		const { comments, count } = await api(`/posts/${slug}/comments`);
		$("comment-count").textContent = count ? `(${count})` : "";
		container.replaceChildren(
			...(comments.length
				? comments.map((comment) => commentElement(comment, false))
				: [h("p", { class: "no-comments" }, "No comments have been published yet. Be the first to add one.")])
		);
	} catch (error) {
		container.replaceChildren(
			h("p", { class: "status-box status-error" }, `The discussion could not be loaded. ${error.message}`)
		);
	}
}

// ---------- The comment form ----------
const form = $("comment-form");

function sourceRow() {
	const row = h(
		"div",
		{ class: "source-row" },
		h("input", {
			type: "url", class: "comment-name source-url", maxLength: 500, inputMode: "url",
			placeholder: "https://www.congress.gov/…", "aria-label": "Link to your source",
		}),
		h("input", {
			type: "text", class: "comment-name source-note", maxLength: 200,
			placeholder: "What this source supports", "aria-label": "What this source supports",
		}),
		h("button", {
			type: "button", class: "remove-source", "aria-label": "Remove this source", title: "Remove this source",
			onclick: () => {
				row.remove();
				updateSourceControls();
			},
		}, "×")
	);
	return row;
}

function updateSourceControls() {
	const rows = $("source-rows").children;
	$("add-source").hidden = rows.length >= limits.sourcesMax;
	for (const row of rows) row.querySelector(".remove-source").hidden = rows.length === 1;
}

function addSourceRow() {
	$("source-rows").append(sourceRow());
	updateSourceControls();
}

function updateCharCount() {
	const length = form.elements.content.value.trim().length;
	const minimum = replyTo ? limits.replyMin : limits.commentMin;
	const counter = $("char-count");
	if (length < minimum) {
		counter.textContent = `${minimum - length} more character${minimum - length === 1 ? "" : "s"} needed`;
	} else {
		counter.textContent = `${length} / ${limits.commentMax}`;
	}
}

function startReply(comment, element) {
	replyTo = comment;
	$("reply-name").textContent = comment.author_name;
	$("reply-banner").hidden = false;
	$("form-title").textContent = "Write a reply";
	element.querySelector(".reply-slot").append(form);
	clearMessages();
	updateCharCount();
	form.elements.content.focus();
}

function cancelReply() {
	replyTo = null;
	$("reply-banner").hidden = true;
	$("form-title").textContent = "Add to the discussion";
	$("form-home").prepend(form);
	updateCharCount();
}

function clearMessages() {
	$("form-errors").hidden = true;
	$("form-errors").replaceChildren();
	$("form-success").hidden = true;
}

function showErrors(message, details) {
	const box = $("form-errors");
	box.replaceChildren(h("strong", null, message));
	if (details.length) box.append(h("ul", null, details.map((detail) => h("li", null, detail))));
	box.hidden = false;
	box.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function collectSources() {
	return [...$("source-rows").children]
		.map((row) => ({
			url: row.querySelector(".source-url").value.trim(),
			note: row.querySelector(".source-note").value.trim(),
		}))
		.filter((source) => source.url || source.note);
}

// Quick checks in the browser. The server applies the full standards.
function localProblems(sources) {
	const problems = [];
	const minimum = replyTo ? limits.replyMin : limits.commentMin;
	if (form.elements.author_name.value.trim().length < 2) problems.push("Enter your name.");
	if (!form.elements.author_email.validity.valid || !form.elements.author_email.value.trim()) {
		problems.push("Enter a valid email address. It is never published.");
	}
	if (form.elements.content.value.trim().length < minimum) {
		problems.push(`Your ${replyTo ? "reply" : "comment"} needs at least ${minimum} characters.`);
	}
	if (!sources.some((source) => source.url)) {
		problems.push("Every comment must cite at least one factual source.");
	}
	if (!form.elements.rules_accepted.checked) {
		problems.push("Confirm that you have read the Discussion Standards.");
	}
	if (turnstile.siteKey && !turnstile.token) {
		problems.push("Please complete the bot check.");
	}
	return problems;
}

async function submitComment(event) {
	event.preventDefault();
	clearMessages();

	const sources = collectSources();
	const problems = localProblems(sources);
	if (problems.length) {
		showErrors("Please fix the following:", problems);
		return;
	}

	const button = $("comment-submit");
	button.disabled = true;
	button.textContent = "Submitting…";
	try {
		const result = await api(`/posts/${slug}/comments`, {
			method: "POST",
			body: {
				author_name: form.elements.author_name.value,
				author_email: form.elements.author_email.value,
				content: form.elements.content.value,
				sources,
				rules_accepted: form.elements.rules_accepted.checked,
				parent_id: replyTo ? replyTo.id : null,
				website: form.elements.website.value,
				turnstile_token: turnstile.token,
			},
		});

		remember(form.elements.author_name.value, form.elements.author_email.value);
		form.elements.content.value = "";
		form.elements.rules_accepted.checked = false;
		$("source-rows").replaceChildren();
		addSourceRow();
		if (replyTo) cancelReply();
		updateCharCount();

		const success = $("form-success");
		success.textContent = result.message;
		success.hidden = false;
		success.scrollIntoView({ block: "nearest", behavior: "smooth" });
	} catch (error) {
		showErrors(error.message, error.details || []);
	} finally {
		button.disabled = false;
		button.textContent = "Submit for review";
		resetTurnstile();
	}
}

// Remember name and email on this device, purely as a convenience.
function remember(name, email) {
	try {
		localStorage.setItem("gz-commenter", JSON.stringify({ name, email }));
	} catch {
		// Storage may be unavailable; the form still works.
	}
}

function recall() {
	try {
		const saved = JSON.parse(localStorage.getItem("gz-commenter") || "null");
		if (saved?.name) form.elements.author_name.value = saved.name;
		if (saved?.email) form.elements.author_email.value = saved.email;
	} catch {
		// Nothing saved.
	}
}

// ---------- Turnstile (only when the site has it switched on) ----------
function loadTurnstile(siteKey) {
	turnstile.siteKey = siteKey;
	const script = document.createElement("script");
	script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
	script.async = true;
	script.onload = () => {
		turnstile.widgetId = window.turnstile.render("#turnstile-box", {
			sitekey: siteKey,
			action: "comment",
			theme: "light",
			size: "flexible",
			callback: (token) => (turnstile.token = token),
			"expired-callback": () => (turnstile.token = null),
			"error-callback": () => (turnstile.token = null),
		});
	};
	document.head.append(script);
}

function resetTurnstile() {
	// Each token works once, so get a fresh one after every attempt.
	if (turnstile.widgetId === null || !window.turnstile) return;
	turnstile.token = null;
	window.turnstile.reset(turnstile.widgetId);
}

// ---------- Start ----------
async function start() {
	form.addEventListener("submit", submitComment);
	form.elements.content.addEventListener("input", updateCharCount);
	$("add-source").addEventListener("click", addSourceRow);
	$("cancel-reply").addEventListener("click", cancelReply);
	addSourceRow();
	recall();

	api("/config")
		.then((config) => {
			limits = { ...limits, ...config.limits };
			form.elements.content.maxLength = limits.commentMax;
			updateCharCount();
			updateSourceControls();
			if (config.turnstileSiteKey) loadTurnstile(config.turnstileSiteKey);
		})
		.catch(() => updateCharCount());

	try {
		const { post } = await api(`/posts/${slug}`);
		showPost(post);
		loadComments();
	} catch (error) {
		const status = $("post-status");
		status.classList.add("status-error");
		status.textContent =
			error.status === 404 ? "That video could not be found." : `This page could not be loaded. ${error.message}`;
	}
}

start();
