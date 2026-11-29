// Video and thumbnail uploads into R2.
//
// Cloudflare caps a single request body at roughly 100 MB, so the browser cuts
// the file into parts and sends them one at a time (an R2 multipart upload).

import { HttpError, json, readJson } from "./http.js";

const VIDEO_TYPES = {
	"video/mp4": "mp4",
	"video/webm": "webm",
	"video/x-m4v": "m4v",
};
const IMAGE_TYPES = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
};

export const VIDEO_KEY = /^videos\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(mp4|webm|m4v)$/;
export const THUMB_KEY = /^thumbs\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$/;

const PART_SIZE = 10 * 1024 * 1024; // 10 MB; R2 needs every part but the last to be at least 5 MB
const MAX_PART_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

function bucket(env) {
	if (!env.MEDIA) throw new HttpError(500, "Video storage (R2) is not configured.");
	return env.MEDIA;
}

function assertKey(key) {
	if (typeof key !== "string" || !(VIDEO_KEY.test(key) || THUMB_KEY.test(key))) {
		throw new HttpError(400, "Unknown upload.");
	}
}

function assertUploadId(uploadId) {
	if (typeof uploadId !== "string" || !uploadId || uploadId.length > 1024) {
		throw new HttpError(400, "Unknown upload.");
	}
}

export async function startUpload({ request, env }) {
	const body = await readJson(request);
	const size = Number(body.size);
	const contentType = String(body.contentType || "").toLowerCase();

	let extension;
	let folder;
	if (body.kind === "video") {
		extension = VIDEO_TYPES[contentType];
		folder = "videos";
		if (!extension) {
			throw new HttpError(
				400,
				"That video format is not supported. Export the video as MP4 (H.264) and try again."
			);
		}
		if (!(size > 0) || size > MAX_VIDEO_BYTES) {
			throw new HttpError(400, "Videos can be up to 5 GB.");
		}
	} else if (body.kind === "thumbnail") {
		extension = IMAGE_TYPES[contentType];
		folder = "thumbs";
		if (!extension) throw new HttpError(400, "Thumbnails must be JPG, PNG or WebP.");
		if (!(size > 0) || size > MAX_IMAGE_BYTES) {
			throw new HttpError(400, "Thumbnails can be up to 5 MB.");
		}
	} else {
		throw new HttpError(400, "Unknown upload type.");
	}

	const key = `${folder}/${crypto.randomUUID()}.${extension}`;
	const upload = await bucket(env).createMultipartUpload(key, {
		httpMetadata: { contentType },
	});
	return json({ key, uploadId: upload.uploadId, partSize: PART_SIZE }, 201);
}

export async function uploadPart({ request, env, url }) {
	const key = url.searchParams.get("key");
	const uploadId = url.searchParams.get("uploadId");
	const partNumber = Number(url.searchParams.get("partNumber"));
	assertKey(key);
	assertUploadId(uploadId);
	if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
		throw new HttpError(400, "Invalid part number.");
	}

	const data = await request.arrayBuffer();
	if (!data.byteLength) throw new HttpError(400, "That part was empty.");
	if (data.byteLength > MAX_PART_BYTES) throw new HttpError(413, "That part is too large.");

	try {
		const upload = bucket(env).resumeMultipartUpload(key, uploadId);
		const part = await upload.uploadPart(partNumber, data);
		return json({ partNumber: part.partNumber, etag: part.etag });
	} catch (error) {
		console.error("uploadPart failed", error);
		throw new HttpError(400, "That part could not be stored. Try the upload again.");
	}
}

export async function completeUpload({ request, env }) {
	const body = await readJson(request, 2_000_000);
	assertKey(body.key);
	assertUploadId(body.uploadId);
	const parts = Array.isArray(body.parts) ? body.parts : [];
	if (!parts.length) throw new HttpError(400, "No parts were uploaded.");
	const cleanParts = parts
		.map((p) => ({ partNumber: Number(p.partNumber), etag: String(p.etag || "") }))
		.sort((a, b) => a.partNumber - b.partNumber);

	try {
		const upload = bucket(env).resumeMultipartUpload(body.key, body.uploadId);
		const object = await upload.complete(cleanParts);
		return json({ key: object.key, size: object.size });
	} catch (error) {
		console.error("completeUpload failed", error);
		throw new HttpError(400, "The upload could not be finished. Try it again.");
	}
}

export async function abortUpload({ request, env }) {
	const body = await readJson(request);
	assertKey(body.key);
	assertUploadId(body.uploadId);
	try {
		await bucket(env).resumeMultipartUpload(body.key, body.uploadId).abort();
	} catch {
		// Already finished or already gone; nothing left to clean up.
	}
	return json({ ok: true });
}

// Removes a finished file that never got attached to a saved post.
export async function discardMedia({ request, env }) {
	const body = await readJson(request);
	assertKey(body.key);
	const inUse = await env.DB.prepare(
		`SELECT id FROM posts WHERE video_key = ?1 OR thumbnail_key = ?1 LIMIT 1`
	)
		.bind(body.key)
		.first();
	if (inUse) throw new HttpError(409, "That file belongs to a saved post.");
	await bucket(env).delete(body.key);
	return json({ ok: true });
}
