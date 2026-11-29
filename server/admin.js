// Admin API: moderating comments and managing video posts.
// Every handler here runs only after the router has confirmed the admin session.

import { HttpError, json, readJson, toIso, cleanString, nowSql } from "./http.js";
import { hostOf } from "./sources.js";
import { mediaUrl } from "./public.js";
import { VIDEO_KEY, THUMB_KEY } from "./uploads.js";

const COMMENT_STATUSES = ["pending", "approved", "rejected"];

export async function stats({ env }) {
	const [comments, posts] = await env.DB.batch([
		env.DB.prepare(`SELECT status, COUNT(*) AS n FROM comments GROUP BY status`),
		env.DB.prepare(`SELECT status, COUNT(*) AS n FROM posts GROUP BY status`),
	]);
	const commentCounts = { pending: 0, approved: 0, rejected: 0, total: 0 };
	for (const row of comments.results) {
		if (row.status in commentCounts) commentCounts[row.status] = row.n;
		commentCounts.total += row.n;
	}
	const postCounts = { published: 0, draft: 0 };
	for (const row of posts.results) {
		if (row.status in postCounts) postCounts[row.status] = row.n;
	}
	return json({ comments: commentCounts, posts: postCounts });
}

// ---------- Comments ----------

export async function listComments({ env, url }) {
	const status = url.searchParams.get("status") || "pending";
	if (status !== "all" && !COMMENT_STATUSES.includes(status)) {
		throw new HttpError(400, "Unknown status.");
	}
	const [comments, sources] = await env.DB.batch([
		env.DB.prepare(
			`SELECT c.id, c.post_id, c.parent_id, c.author_name, c.author_email, c.content,
				c.status, c.rejection_reason, c.created_at,
				p.title AS post_title, p.slug AS post_slug, p.status AS post_status,
				parent.author_name AS parent_author, parent.content AS parent_content
			 FROM comments c
			 LEFT JOIN posts p ON p.id = c.post_id
			 LEFT JOIN comments parent ON parent.id = c.parent_id
			 WHERE (?1 = 'all' OR c.status = ?1)
			 ORDER BY c.created_at DESC, c.id DESC LIMIT 300`
		).bind(status),
		env.DB.prepare(
			`SELECT s.comment_id, s.url, s.note FROM comment_sources s
			 JOIN comments c ON c.id = s.comment_id
			 WHERE (?1 = 'all' OR c.status = ?1) ORDER BY s.position, s.id`
		).bind(status),
	]);

	const sourcesByComment = new Map();
	for (const s of sources.results) {
		if (!sourcesByComment.has(s.comment_id)) sourcesByComment.set(s.comment_id, []);
		sourcesByComment.get(s.comment_id).push({ url: s.url, note: s.note, host: hostOf(s.url) });
	}

	return json({
		comments: comments.results.map((c) => ({
			id: c.id,
			author_name: c.author_name,
			author_email: c.author_email,
			content: c.content,
			status: c.status,
			rejection_reason: c.rejection_reason,
			created_at: toIso(c.created_at),
			post_title: c.post_title,
			post_slug: c.post_slug,
			post_published: c.post_status === "published",
			reply_to: c.parent_id
				? { author_name: c.parent_author, excerpt: (c.parent_content || "").slice(0, 200) }
				: null,
			sources: sourcesByComment.get(c.id) || [],
		})),
	});
}

export async function updateComment({ request, env, args }) {
	const id = Number(args[0]);
	const body = await readJson(request);
	if (!COMMENT_STATUSES.includes(body.status)) throw new HttpError(400, "Unknown status.");

	let reason = null;
	if (body.status === "rejected") {
		reason = cleanString(body.rejection_reason, 200);
		if (!reason) throw new HttpError(400, "Choose a reason for rejecting this comment.");
	}

	const result = await env.DB.prepare(
		`UPDATE comments SET status = ?, rejection_reason = ?, reviewed_at = datetime('now') WHERE id = ?`
	)
		.bind(body.status, reason, id)
		.run();
	if (!result.meta.changes) throw new HttpError(404, "That comment no longer exists.");
	return json({ ok: true, status: body.status, rejection_reason: reason });
}

export async function deleteComment({ env, args }) {
	const result = await env.DB.prepare(`DELETE FROM comments WHERE id = ?`)
		.bind(Number(args[0]))
		.run();
	if (!result.meta.changes) throw new HttpError(404, "That comment no longer exists.");
	return json({ ok: true });
}

// ---------- Posts ----------

function adminPost(row, sources) {
	return {
		id: row.id,
		slug: row.slug,
		title: row.title,
		excerpt: row.excerpt || "",
		content: row.content || "",
		category: row.category || "",
		status: row.status,
		created_at: toIso(row.created_at),
		updated_at: toIso(row.updated_at),
		published_at: toIso(row.published_at),
		video_key: row.video_key,
		video_url: mediaUrl(row.video_key),
		video_type: row.video_type,
		video_size: row.video_size,
		thumbnail_key: row.thumbnail_key,
		thumbnail_url: mediaUrl(row.thumbnail_key),
		duration_seconds: row.duration_seconds,
		approved_comments: row.approved_comments || 0,
		pending_comments: row.pending_comments || 0,
		sources,
	};
}

const POST_WITH_COUNTS = `SELECT p.*,
	(SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id AND c.status = 'approved') AS approved_comments,
	(SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id AND c.status = 'pending') AS pending_comments
	FROM posts p`;

export async function listPosts({ env }) {
	const { results } = await env.DB.prepare(
		`${POST_WITH_COUNTS} ORDER BY p.status = 'draft' DESC, p.published_at DESC, p.id DESC`
	).all();
	return json({ posts: results.map((row) => adminPost(row, undefined)) });
}

async function loadPost(env, id) {
	const row = await env.DB.prepare(`${POST_WITH_COUNTS} WHERE p.id = ?`).bind(id).first();
	if (!row) throw new HttpError(404, "That post no longer exists.");
	const { results } = await env.DB.prepare(
		`SELECT title, url FROM post_sources WHERE post_id = ? ORDER BY position, id`
	)
		.bind(id)
		.all();
	return adminPost(row, results);
}

export async function getPost({ env, args }) {
	return json({ post: await loadPost(env, Number(args[0])) });
}

function slugify(text) {
	return text
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/['’]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80)
		.replace(/-+$/, "");
}

// Checks and tidies the post form. Publishing is stricter than saving a draft.
async function readPostForm(request, env) {
	const body = await readJson(request);
	const errors = [];

	const title = cleanString(body.title, 200);
	if (title.length < 3) errors.push("Give the post a title.");

	const slug = slugify(cleanString(body.slug, 120) || title);
	if (!slug) errors.push("The web address (slug) needs at least one letter or number.");

	const status = body.status === "published" ? "published" : "draft";
	const excerpt = cleanString(body.excerpt, 400);
	const content = cleanString(body.content, 50_000);
	const category = cleanString(body.category, 60);

	const videoKey = body.video_key ? String(body.video_key) : null;
	const thumbnailKey = body.thumbnail_key ? String(body.thumbnail_key) : null;
	if (videoKey && !VIDEO_KEY.test(videoKey)) errors.push("The video upload is not valid.");
	if (thumbnailKey && !THUMB_KEY.test(thumbnailKey)) errors.push("The thumbnail upload is not valid.");

	let duration = Number(body.duration_seconds);
	duration = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null;

	const sources = [];
	for (const [index, source] of (Array.isArray(body.sources) ? body.sources : []).entries()) {
		const sourceTitle = cleanString(source?.title, 200);
		const rawUrl = cleanString(source?.url, 500);
		if (!sourceTitle && !rawUrl) continue;
		let parsed;
		try {
			parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(rawUrl) ? rawUrl : "https://" + rawUrl);
		} catch {
			parsed = null;
		}
		if (!parsed || !/^https?:$/.test(parsed.protocol) || !parsed.hostname.includes(".")) {
			errors.push(`Source ${index + 1}: enter a full web address.`);
			continue;
		}
		if (!sourceTitle) {
			errors.push(`Source ${index + 1}: give the source a name (for example the report or article title).`);
			continue;
		}
		sources.push({ title: sourceTitle, url: parsed.toString() });
	}
	if (sources.length > 30) errors.push("List no more than 30 sources.");

	if (status === "published") {
		if (!videoKey) errors.push("Upload a video before publishing.");
		if (!excerpt) errors.push("Add a short summary before publishing.");
		if (!sources.length) {
			errors.push("List at least one source before publishing. The same standard applies to the videos as to the comments.");
		}
	}

	let videoType = null;
	let videoSize = null;
	if (videoKey && VIDEO_KEY.test(videoKey)) {
		const object = await env.MEDIA?.head(videoKey);
		if (!object) {
			errors.push("The uploaded video could not be found in storage. Upload it again.");
		} else {
			videoType = object.httpMetadata?.contentType || "video/mp4";
			videoSize = object.size;
		}
	}

	if (errors.length) throw new HttpError(422, "The post could not be saved.", errors);
	return {
		title, slug, status, excerpt, content, category,
		videoKey, videoType, videoSize, thumbnailKey, duration, sources,
	};
}

function sourceInserts(env, postId, sources) {
	return sources.map((source, index) =>
		env.DB.prepare(
			`INSERT INTO post_sources (post_id, title, url, position) VALUES (?, ?, ?, ?)`
		).bind(postId, source.title, source.url, index)
	);
}

async function assertSlugFree(env, slug, exceptId) {
	const clash = await env.DB.prepare(`SELECT id FROM posts WHERE slug = ? AND id != ?`)
		.bind(slug, exceptId)
		.first();
	if (clash) {
		throw new HttpError(422, "The post could not be saved.", [
			`Another post already uses the web address "${slug}". Change the slug.`,
		]);
	}
}

async function deleteMedia(env, keys) {
	const list = keys.filter(Boolean);
	if (list.length && env.MEDIA) await env.MEDIA.delete(list);
}

export async function createPost({ request, env }) {
	const form = await readPostForm(request, env);
	// A new post with a title that was used before gets "-2", "-3"… on its address.
	const baseSlug = form.slug;
	for (let n = 2; n <= 50; n++) {
		const taken = await env.DB.prepare(`SELECT id FROM posts WHERE slug = ?`).bind(form.slug).first();
		if (!taken) break;
		form.slug = `${baseSlug}-${n}`;
	}
	await assertSlugFree(env, form.slug, 0);
	const now = nowSql();
	const inserted = await env.DB.prepare(
		`INSERT INTO posts
			(title, slug, content, excerpt, category, status, video_key, video_type, video_size,
			 thumbnail_key, duration_seconds, created_at, updated_at, published_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			form.title, form.slug, form.content, form.excerpt, form.category, form.status,
			form.videoKey, form.videoType, form.videoSize, form.thumbnailKey, form.duration,
			now, now, now
		)
		.run();
	const id = inserted.meta.last_row_id;
	if (form.sources.length) await env.DB.batch(sourceInserts(env, id, form.sources));
	return json({ post: await loadPost(env, id) }, 201);
}

export async function updatePost({ request, env, args }) {
	const id = Number(args[0]);
	const existing = await env.DB.prepare(`SELECT * FROM posts WHERE id = ?`).bind(id).first();
	if (!existing) throw new HttpError(404, "That post no longer exists.");

	const form = await readPostForm(request, env);
	await assertSlugFree(env, form.slug, id);

	const now = nowSql();
	const newlyPublished = form.status === "published" && existing.status !== "published";
	await env.DB.batch([
		env.DB.prepare(
			`UPDATE posts SET title = ?, slug = ?, content = ?, excerpt = ?, category = ?, status = ?,
				video_key = ?, video_type = ?, video_size = ?, thumbnail_key = ?, duration_seconds = ?,
				updated_at = ?, published_at = ?
			 WHERE id = ?`
		).bind(
			form.title, form.slug, form.content, form.excerpt, form.category, form.status,
			form.videoKey, form.videoType, form.videoSize, form.thumbnailKey, form.duration,
			now, newlyPublished ? now : existing.published_at, id
		),
		env.DB.prepare(`DELETE FROM post_sources WHERE post_id = ?`).bind(id),
		...sourceInserts(env, id, form.sources),
	]);

	// Remove files this post no longer uses.
	await deleteMedia(env, [
		existing.video_key !== form.videoKey ? existing.video_key : null,
		existing.thumbnail_key !== form.thumbnailKey ? existing.thumbnail_key : null,
	]);

	return json({ post: await loadPost(env, id) });
}

export async function deletePost({ env, args }) {
	const id = Number(args[0]);
	const existing = await env.DB.prepare(
		`SELECT video_key, thumbnail_key FROM posts WHERE id = ?`
	)
		.bind(id)
		.first();
	if (!existing) throw new HttpError(404, "That post no longer exists.");
	// Comments and sources go with it (ON DELETE CASCADE).
	await env.DB.prepare(`DELETE FROM posts WHERE id = ?`).bind(id).run();
	await deleteMedia(env, [existing.video_key, existing.thumbnail_key]);
	return json({ ok: true });
}
