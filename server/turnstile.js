// Cloudflare Turnstile (the bot check), used on the comment form and admin sign-in.
// It is only active when both the site key and the secret are configured.

import { HttpError } from "./http.js";

// The widget's secret key. Stored on the Pages project as the secret
// GEEZERS_TURNSTILE_KEY (TURNSTILE_SECRET also works).
function turnstileSecret(env) {
	return env.TURNSTILE_SECRET || env.GEEZERS_TURNSTILE_KEY || "";
}

export function turnstileEnabled(env) {
	return Boolean(env.TURNSTILE_SITE_KEY && turnstileSecret(env));
}

// Checks a token with Cloudflare. Fails closed: any doubt means the request is
// refused. `action` must match the action the widget was rendered with, so a
// token earned on one form cannot be spent on another.
export async function verifyTurnstile(request, env, token, action) {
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
	} catch (error) {
		console.error("Turnstile check could not be completed:", error.message);
		throw refused;
	}
	if (!result.success || result.action !== action || !allowedHosts.has(result.hostname)) {
		// Visible in the Pages function logs; never sent to the browser.
		console.error("Turnstile refused:", JSON.stringify({
			success: result.success,
			errors: result["error-codes"],
			action: result.action,
			expectedAction: action,
			hostname: result.hostname,
		}));
		throw refused;
	}
}
