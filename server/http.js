// Small HTTP helpers shared by the API handlers.

export class HttpError extends Error {
	constructor(status, message, details) {
		super(message);
		this.status = status;
		this.details = details;
	}
}

export function json(data, status = 200, extraHeaders = {}) {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			...extraHeaders,
		},
	});
}

export async function readJson(request, maxBytes = 200_000) {
	const type = (request.headers.get("Content-Type") || "").toLowerCase();
	if (!type.includes("application/json")) {
		throw new HttpError(415, "Requests must be sent as JSON.");
	}
	const text = await request.text();
	if (text.length > maxBytes) {
		throw new HttpError(413, "That request is too large.");
	}
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		throw new HttpError(400, "The request was not valid JSON.");
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new HttpError(400, "The request was not valid JSON.");
	}
	return value;
}

// SQLite stores "YYYY-MM-DD HH:MM:SS" in UTC with no zone marker. Browsers
// would read that as local time, so hand out proper ISO strings instead.
export function toIso(sqlTime) {
	if (typeof sqlTime !== "string") return null;
	return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(sqlTime)
		? sqlTime.replace(" ", "T") + "Z"
		: sqlTime;
}

export function nowSql() {
	return new Date().toISOString().slice(0, 19).replace("T", " ");
}

// Reject cross-site writes. Browsers attach Origin to every non-GET fetch.
export function assertSameOrigin(request) {
	const origin = request.headers.get("Origin");
	if (!origin) return;
	let originHost;
	try {
		originHost = new URL(origin).host;
	} catch {
		throw new HttpError(403, "Cross-site requests are not allowed.");
	}
	if (originHost !== new URL(request.url).host) {
		throw new HttpError(403, "Cross-site requests are not allowed.");
	}
}

export function cleanString(value, maxLength) {
	if (typeof value !== "string") return "";
	return value.replace(/\u0000/g, "").trim().slice(0, maxLength);
}
