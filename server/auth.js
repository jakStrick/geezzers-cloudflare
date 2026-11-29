// Admin sign-in: credentials come from the ADMIN_USERNAME / ADMIN_PASSWORD
// secrets. A successful sign-in sets a signed, HttpOnly session cookie, so the
// password itself is never stored in the browser.

import { HttpError, json, readJson, cleanString } from "./http.js";
import { turnstileEnabled, verifyTurnstile } from "./turnstile.js";

const COOKIE = "gz_admin";
const SESSION_HOURS = 12;
const MAX_FAILED_LOGINS = 8; // per address, per 15 minutes

const encoder = new TextEncoder();

function toBase64Url(buffer) {
	let binary = "";
	for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text) {
	const padded = text.replace(/-/g, "+").replace(/_/g, "/");
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

async function sha256(text) {
	return crypto.subtle.digest("SHA-256", encoder.encode(text));
}

function hex(buffer) {
	return [...new Uint8Array(buffer)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

function configured(env) {
	return Boolean(env.ADMIN_USERNAME && env.ADMIN_PASSWORD);
}

// The signing key is derived from the admin credentials, so changing the
// password signs everyone out and there is no extra secret to manage.
async function sessionKey(env) {
	const material = await sha256(
		`geezzers-session|${env.ADMIN_USERNAME}|${env.ADMIN_PASSWORD}`
	);
	return crypto.subtle.importKey(
		"raw",
		material,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"]
	);
}

async function safeEqual(a, b) {
	const [da, db] = await Promise.all([sha256(String(a)), sha256(String(b))]);
	return crypto.subtle.timingSafeEqual(da, db);
}

function readCookie(request, name) {
	const header = request.headers.get("Cookie") || "";
	for (const part of header.split(";")) {
		const index = part.indexOf("=");
		if (index === -1) continue;
		if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
	}
	return null;
}

function cookieHeader(request, value, maxAgeSeconds) {
	const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
	return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`;
}

export async function isAdmin(request, env) {
	if (!configured(env)) return false;
	const token = readCookie(request, COOKIE);
	if (!token) return false;
	const [expires, signature] = token.split(".");
	if (!expires || !signature || !/^\d+$/.test(expires)) return false;
	if (Number(expires) < Date.now()) return false;
	try {
		return await crypto.subtle.verify(
			"HMAC",
			await sessionKey(env),
			fromBase64Url(signature),
			encoder.encode(`admin:${expires}`)
		);
	} catch {
		return false;
	}
}

// A one-way fingerprint of the visitor's address, used only for rate limits.
export async function ipHash(request, env) {
	const ip = request.headers.get("CF-Connecting-IP") || "local";
	return hex(await sha256(`ip|${ip}|${env.ADMIN_PASSWORD || ""}`)).slice(0, 32);
}

export async function login({ request, env }) {
	if (!configured(env)) {
		throw new HttpError(500, "Admin sign-in is not configured on the server.");
	}
	const fingerprint = await ipHash(request, env);
	const recent = await env.DB.prepare(
		`SELECT COUNT(*) AS n FROM login_attempts
		 WHERE ip_hash = ? AND created_at > datetime('now', '-15 minutes')`
	)
		.bind(fingerprint)
		.first();
	if (recent.n >= MAX_FAILED_LOGINS) {
		throw new HttpError(429, "Too many failed attempts. Try again in 15 minutes.");
	}

	const body = await readJson(request);
	if (turnstileEnabled(env)) {
		await verifyTurnstile(request, env, body.turnstile_token, "login");
	}
	const username = cleanString(body.username, 200);
	const password = typeof body.password === "string" ? body.password : "";

	const [userOk, passOk] = await Promise.all([
		safeEqual(username, env.ADMIN_USERNAME),
		safeEqual(password, env.ADMIN_PASSWORD),
	]);

	if (!userOk || !passOk) {
		await env.DB.batch([
			env.DB.prepare(`INSERT INTO login_attempts (ip_hash) VALUES (?)`).bind(fingerprint),
			env.DB.prepare(
				`DELETE FROM login_attempts WHERE created_at < datetime('now', '-1 day')`
			),
		]);
		throw new HttpError(401, "Invalid username or password.");
	}

	const expires = Date.now() + SESSION_HOURS * 3600 * 1000;
	const signature = await crypto.subtle.sign(
		"HMAC",
		await sessionKey(env),
		encoder.encode(`admin:${expires}`)
	);
	const token = `${expires}.${toBase64Url(signature)}`;
	return json({ authenticated: true }, 200, {
		"Set-Cookie": cookieHeader(request, token, SESSION_HOURS * 3600),
	});
}

export async function logout({ request }) {
	return json({ authenticated: false }, 200, {
		"Set-Cookie": cookieHeader(request, "", 0),
	});
}

export async function session({ request, env }) {
	return json({ authenticated: await isAdmin(request, env) });
}
