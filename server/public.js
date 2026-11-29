// Public API: what visitors can read, and how they submit a comment.

import { HttpError, json, readJson, toIso } from "./http.js";
import { ipHash } from "./auth.js";
import { LIMITS, validateComment, hostOf } from "./sources.js";

const COMMENTS_PER_10_MIN = 3;
const COMMENTS_PER_DAY = 20;

export function mediaUrl(key) {
	return key ? `/media/${key}` : null;
}

function publicPost(row, withContent) {
	const post = {
		id: row.id,
		slug: row.slug,
		title: row.title,
		excerpt: row.excerpt || "",
		category: row.category || "",
		published_at: toIso(row.published_at),
		duration_seconds: row.duration_seconds || null,
		thumbnail_url: mediaUrl(row.thumbnail_key),
		has_video: Boolean(row.video_key),
		comment_count: row.comment_count || 0,
	};
	if (withContent) {
		post.content = row.content || "";
		post.video_url = mediaUrl(row.video_key);
		post.video_type = row.video_type || null;
	}
	return post;
}

const COMMENT_COUNT = `(SELECT COUNT(*) FROM comments c
	WHERE c.post_id = p.id AND c.status = 'approved') AS comment_count`;

export async function config({ env }) {
	return json(
		{
			siteName: env.SITE_NAME || "The Geezzers' Gazzette",
			turnstileSiteKey: turnstileEnabled(env) ? env.TURNSTILE_SITE_KEY : null,
			limits: LIMITS,
		},
		200,
		{ "Cache-Control": "public, max-age=300" }
	);
}

export async function listPosts({ env }) {
	const { results } = await env.DB.prepare(
		`SELECT p.*, ${COMMENT_COUNT} FROM posts p
		 WHERE p.status = 'published'
		 ORDER BY p.published_at DESC, p.id DESC LIMIT 100`
	).all();
	return json({ posts: results.map((row) => publicPost(row, false)) });
}

async function findPublishedPost(env, slug) {
	const row = await env.DB.prepare(
		`SELECT p.*, ${COMMENT_COUNT} FROM posts p
		 WHERE p.slug = ? AND p.status = 'published'`
	)
		.bind(slug)
		.first();
	if (!row) throw new HttpError(404, "That post could not be found.");
	return row;
}

export async function getPost({ env, args }) {
	const row = await findPublishedPost(env, args[0]);
	const { results } = await env.DB.prepare(
		`SELECT title, url FROM post_sources WHERE post_id = ? ORDER BY position, id`
	)
		.bind(row.id)
		.all();
	const post = publicPost(row, true);
	post.sources = results.map((s) => ({ title: s.title, url: s.url, host: hostOf(s.url) }));
	return json({ post });
}

export async function listComments({ env, args }) {
	const post = await findPublishedPost(env, args[0]);
	const [comments, sources] = await env.DB.batch([
		env.DB.prepare(
			`SELECT id, parent_id, author_name, content, created_at FROM comments
			 WHERE post_id = ? AND status = 'approved' ORDER BY created_at, id`
		).bind(post.id),
		env.DB.prepare(
			`SELECT s.comment_id, s.url, s.note FROM comment_sources s
			 JOIN comments c ON c.id = s.comment_id
			 WHERE c.post_id = ? AND c.status = 'approved' ORDER BY s.position, s.id`
		).bind(post.id),
	]);

	const byId = new Map();
	for (const row of comments.results) {
		byId.set(row.id, {
			id: row.id,
			parent_id: row.parent_id,
			author_name: row.author_name,
			content: row.content,
			created_at: toIso(row.created_at),
			sources: [],
			replies: [],
		});
	}
	for (const source of sources.results) {
		byId.get(source.comment_id)?.sources.push({
			url: source.url,
			note: source.note,
			host: hostOf(source.url),
		});
	}

	// One level of threading. A reply only shows while its parent is approved.
	const thread = [];
	let count = 0;
	for (const comment of byId.values()) {
		if (comment.parent_id === null) {
			thread.push(comment);
			count++;
		} else if (byId.get(comment.parent_id)?.parent_id === null) {
			byId.get(comment.parent_id).replies.push(comment);
			count++;
		}
	}
	return json({ comments: thread, count });
}

// The widget's secret key. Stored on the Pages project as the secret
// GEEZERS_TURNSTILE_KEY (TURNSTILE_SECRET also works).
function turnstileSecret(env) {
	return env.TURNSTILE_SECRET || env.GEEZERS_TURNSTILE_KEY || "";
}

function turnstileEnabled(env) {
	return Boolean(env.TURNSTILE_SITE_KEY && turnstileSecret(env));
}

// Server-side Turnstile check. Fails closed: any doubt means the comment is refused.
async function verifyTurnstile(request, env, token) {
	const refused = new HttpError(403, "The bot check did not pass. Reload the page and try again.");
	const allowedHosts = new Set(
		String(env.TURNSTILE_HOSTNAMES || "")
			.split(",")
			.map((h) => h.trim())
			.filter(Boolean)
	);
	if (typeof token !== "string" || !token || token.length > 2048 || !allowedHosts.size) {
		throw refused;
	}
	let result;
	try {
		const response = await fetch(
			"https://challenges.cloudflare.com/turnstile/v0/siteverify",
			{
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				signal: AbortSignal.timeout(10_000),
				body: new URLSearchParams({
					secret: turnstileSecret(env),
					response: token,
					remoteip: request.headers.get("CF-Connecting-IP") || "",
				}),
			}
		);
		if (!response.ok) throw new Error(`siteverify ${response.status}`);
		result = await response.json();
	} catch {
		throw refused;
	}
	if (!result.success || result.action !== "comment" || !allowedHosts.has(result.hostname)) {
		throw refused;
	}
}

const RECEIVED =
	"Thank you. Your comment is in the review queue. It will appear once a moderator has checked it and its sources against the Discussion Standards.";

export async function createComment({ request, env, args }) {
	const post = await findPublishedPost(env, args[0]);
	const body = await readJson(request);

	// Hidden field that people never see. Only bots fill it in; pretend it worked.
	if (typeof body.website === "string" && body.website.trim() !== "") {
		return json({ ok: true, message: RECEIVED }, 201);
	}

	const { errors, value } = validateComment(body);
	if (errors.length) {
		throw new HttpError(422, "Your comment does not meet the Discussion Standards yet.", errors);
	}

	if (turnstileEnabled(env)) {
		await verifyTurnstile(request, env, body.turnstile_token);
	}

	const fingerprint = await ipHash(request, env);
	const rate = await env.DB.prepare(
		`SELECT
			SUM(created_at > datetime('now', '-10 minutes')) AS recent,
			COUNT(*) AS today
		 FROM comments
		 WHERE ip_hash = ? AND created_at > datetime('now', '-1 day')`
	)
		.bind(fingerprint)
		.first();
	if ((rate.recent || 0) >= COMMENTS_PER_10_MIN || (rate.today || 0) >= COMMENTS_PER_DAY) {
		throw new HttpError(429, "You are posting too quickly. Please wait a while before commenting again.");
	}

	let parentId = null;
	if (value.parent_id !== null) {
		const parent = await env.DB.prepare(
			`SELECT id, parent_id FROM comments
			 WHERE id = ? AND post_id = ? AND status = 'approved'`
		)
			.bind(value.parent_id, post.id)
			.first();
		if (!parent) throw new HttpError(400, "The comment you are replying to could not be found.");
		parentId = parent.parent_id ?? parent.id; // keep threads one level deep
	}

	const inserted = await env.DB.prepare(
		`INSERT INTO comments
			(post_id, parent_id, author_name, author_email, content, status, rules_accepted, ip_hash, created_at)
		 VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, datetime('now'))`
	)
		.bind(post.id, parentId, value.author_name, value.author_email, value.content, fingerprint)
		.run();
	const commentId = inserted.meta.last_row_id;

	await env.DB.batch(
		value.sources.map((source, index) =>
			env.DB.prepare(
				`INSERT INTO comment_sources (comment_id, url, note, position) VALUES (?, ?, ?, ?)`
			).bind(commentId, source.url, source.note, index)
		)
	);

	return json({ ok: true, message: RECEIVED }, 201);
}
