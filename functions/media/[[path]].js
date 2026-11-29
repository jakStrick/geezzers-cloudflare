// /media/* — streams videos and thumbnails out of R2.
// Supports Range requests, which is what lets a viewer skip around in a video.

import { VIDEO_KEY, THUMB_KEY } from "../../server/uploads.js";

function notFound() {
	return new Response("Not found", { status: 404 });
}

export async function onRequest({ request, env, params }) {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("Method not allowed", {
			status: 405,
			headers: { Allow: "GET, HEAD" },
		});
	}
	const key = [].concat(params.path || []).join("/");
	if (!env.MEDIA || !(VIDEO_KEY.test(key) || THUMB_KEY.test(key))) return notFound();

	const headers = new Headers({
		"Accept-Ranges": "bytes",
		// File names are random and never reused, so they can be cached for good.
		"Cache-Control": "public, max-age=31536000, immutable",
		"X-Content-Type-Options": "nosniff",
	});

	if (request.method === "HEAD") {
		const head = await env.MEDIA.head(key);
		if (!head) return notFound();
		head.writeHttpMetadata(headers);
		headers.set("ETag", head.httpEtag);
		headers.set("Content-Length", String(head.size));
		return new Response(null, { headers });
	}

	let object;
	try {
		object = await env.MEDIA.get(key, {
			range: request.headers,
			onlyIf: request.headers,
		});
	} catch {
		return new Response("Requested range not satisfiable", { status: 416 });
	}
	if (!object) return notFound();

	object.writeHttpMetadata(headers);
	headers.set("ETag", object.httpEtag);

	// No body means the browser's cached copy is still good.
	if (!("body" in object)) return new Response(null, { status: 304, headers });

	if (request.headers.has("Range") && object.range) {
		const size = object.size;
		let start;
		let end;
		if ("suffix" in object.range) {
			start = Math.max(0, size - object.range.suffix);
			end = size - 1;
		} else {
			start = object.range.offset ?? 0;
			end = object.range.length !== undefined ? start + object.range.length - 1 : size - 1;
		}
		headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
		headers.set("Content-Length", String(end - start + 1));
		return new Response(object.body, { status: 206, headers });
	}

	headers.set("Content-Length", String(object.size));
	return new Response(object.body, { headers });
}
