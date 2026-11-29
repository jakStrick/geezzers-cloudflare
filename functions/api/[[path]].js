// /api/* — one small router in front of the handlers in /server.

import { HttpError, json, assertSameOrigin } from "../../server/http.js";
import * as auth from "../../server/auth.js";
import * as site from "../../server/public.js";
import * as admin from "../../server/admin.js";
import * as uploads from "../../server/uploads.js";

const SLUG = "([a-z0-9]+(?:-[a-z0-9]+)*)";
const ADMIN = { admin: true };

// [method, path pattern, handler, options]
const routes = [
	["GET", /^config$/, site.config],
	["GET", /^posts$/, site.listPosts],
	["GET", new RegExp(`^posts/${SLUG}$`), site.getPost],
	["GET", new RegExp(`^posts/${SLUG}/comments$`), site.listComments],
	["POST", new RegExp(`^posts/${SLUG}/comments$`), site.createComment],

	["POST", /^admin\/login$/, auth.login],
	["POST", /^admin\/logout$/, auth.logout],
	["GET", /^admin\/session$/, auth.session],

	["GET", /^admin\/stats$/, admin.stats, ADMIN],
	["GET", /^admin\/comments$/, admin.listComments, ADMIN],
	["PATCH", /^admin\/comments\/(\d+)$/, admin.updateComment, ADMIN],
	["DELETE", /^admin\/comments\/(\d+)$/, admin.deleteComment, ADMIN],

	["GET", /^admin\/posts$/, admin.listPosts, ADMIN],
	["POST", /^admin\/posts$/, admin.createPost, ADMIN],
	["GET", /^admin\/posts\/(\d+)$/, admin.getPost, ADMIN],
	["PUT", /^admin\/posts\/(\d+)$/, admin.updatePost, ADMIN],
	["DELETE", /^admin\/posts\/(\d+)$/, admin.deletePost, ADMIN],

	["POST", /^admin\/uploads$/, uploads.startUpload, ADMIN],
	["PUT", /^admin\/uploads\/part$/, uploads.uploadPart, ADMIN],
	["POST", /^admin\/uploads\/complete$/, uploads.completeUpload, ADMIN],
	["POST", /^admin\/uploads\/abort$/, uploads.abortUpload, ADMIN],
	["POST", /^admin\/uploads\/discard$/, uploads.discardMedia, ADMIN],
];

export async function onRequest(context) {
	const { request, env, params } = context;
	const url = new URL(request.url);
	const path = [].concat(params.path || []).join("/");

	try {
		if (!env.DB) throw new HttpError(500, "The database is not configured.");
		if (request.method !== "GET" && request.method !== "HEAD") {
			assertSameOrigin(request);
		}

		let pathExists = false;
		for (const [method, pattern, handler, options] of routes) {
			const match = pattern.exec(path);
			if (!match) continue;
			pathExists = true;
			if (method !== request.method) continue;
			if (options?.admin && !(await auth.isAdmin(request, env))) {
				throw new HttpError(401, "Please sign in.");
			}
			return await handler({ request, env, url, args: match.slice(1) });
		}
		throw pathExists
			? new HttpError(405, "Method not allowed.")
			: new HttpError(404, "Not found.");
	} catch (error) {
		if (error instanceof HttpError) {
			return json({ error: error.message, details: error.details }, error.status);
		}
		// Log the detail on the server; never send it to the browser.
		console.error("API error:", error);
		return json({ error: "Something went wrong on our end. Please try again." }, 500);
	}
}
