// The discussion standards, as code. Every comment must cite at least one
// source, and social media, meme sites and link shorteners do not count.
//
// To change what is allowed, edit the lists below.

export const LIMITS = {
	nameMin: 2,
	nameMax: 60,
	commentMin: 100,
	replyMin: 50,
	commentMax: 5000,
	sourcesMin: 1,
	sourcesMax: 5,
	noteMin: 10,
	noteMax: 200,
	urlMax: 500,
};

const SOCIAL_MEDIA = [
	"reddit.com", "redd.it", "twitter.com", "x.com", "facebook.com", "fb.com",
	"fb.watch", "instagram.com", "tiktok.com", "threads.net", "threads.com",
	"truthsocial.com", "bsky.app", "mastodon.social", "gab.com", "parler.com",
	"gettr.com", "snapchat.com", "pinterest.com", "tumblr.com", "linkedin.com",
	"discord.com", "discord.gg", "t.me", "telegram.org", "whatsapp.com",
	"vk.com", "4chan.org", "4channel.org", "8kun.top", "quora.com", "nextdoor.com",
];

const MEME_AND_IMAGE_SITES = [
	"imgur.com", "9gag.com", "imgflip.com", "knowyourmeme.com", "giphy.com",
	"tenor.com", "memegenerator.net", "ifunny.co", "me.me", "makeameme.org",
	"gfycat.com", "postimg.cc", "ibb.co", "tinypic.com", "flickr.com",
];

const LINK_SHORTENERS = [
	"bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly",
	"rebrand.ly", "cutt.ly", "shorturl.at", "tiny.cc", "lnkd.in", "rb.gy",
	"v.gd", "t.ly", "shorturl.com",
];

const IMAGE_FILE = /\.(jpe?g|png|gif|webp|bmp|svg|avif|heic|tiff?)$/i;

function matches(host, list) {
	return list.find((domain) => host === domain || host.endsWith("." + domain));
}

// Returns { ok: true, url, host } or { ok: false, reason }.
export function checkSourceUrl(raw) {
	let text = typeof raw === "string" ? raw.trim() : "";
	if (!text) return { ok: false, reason: "A source link is missing." };
	if (text.length > LIMITS.urlMax) {
		return { ok: false, reason: "That link is too long." };
	}
	if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = "https://" + text;

	let url;
	try {
		url = new URL(text);
	} catch {
		return { ok: false, reason: `"${raw}" is not a valid web address.` };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		return { ok: false, reason: "Source links must start with http:// or https://." };
	}
	if (url.username || url.password) {
		return { ok: false, reason: "Source links cannot contain a username or password." };
	}

	const host = url.hostname.toLowerCase().replace(/^www\./, "");
	const looksLikeIp = /^[\d.]+$/.test(host) || host.includes(":");
	if (!host.includes(".") || looksLikeIp || host.endsWith(".local") || host === "localhost") {
		return { ok: false, reason: `"${raw}" is not a public web address.` };
	}

	if (matches(host, SOCIAL_MEDIA)) {
		return {
			ok: false,
			reason: `${host} is social media, which is not accepted as a source. Link to the original reporting, document or data instead.`,
		};
	}
	if (matches(host, MEME_AND_IMAGE_SITES)) {
		return {
			ok: false,
			reason: `${host} is a meme or image site, which is not accepted as a source.`,
		};
	}
	if (matches(host, LINK_SHORTENERS)) {
		return {
			ok: false,
			reason: `${host} is a link shortener. Paste the full address of the page you are citing.`,
		};
	}
	if (IMAGE_FILE.test(url.pathname)) {
		return {
			ok: false,
			reason: "A picture is not a source. Link to the page or document it came from.",
		};
	}

	return { ok: true, url: url.toString(), host };
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function clean(value, max) {
	return typeof value === "string"
		? value.replace(/\u0000/g, "").replace(/\r\n/g, "\n").trim().slice(0, max)
		: "";
}

// Checks a submitted comment against the standards.
// Returns { errors: [...] } or { errors: [], value: {...} }.
export function validateComment(body) {
	const errors = [];

	const isReply = body.parent_id !== undefined && body.parent_id !== null && body.parent_id !== "";
	let parentId = null;
	if (isReply) {
		parentId = Number(body.parent_id);
		if (!Number.isInteger(parentId) || parentId < 1) {
			errors.push("The comment you are replying to could not be found.");
		}
	}

	const name = clean(body.author_name, LIMITS.nameMax + 1);
	if (name.length < LIMITS.nameMin || name.length > LIMITS.nameMax) {
		errors.push(`Enter your name (${LIMITS.nameMin} to ${LIMITS.nameMax} characters).`);
	} else if (/https?:|www\./i.test(name)) {
		errors.push("Your name cannot contain a link.");
	}

	const email = clean(body.author_email, 255).toLowerCase();
	if (!EMAIL.test(email) || email.length > 254) {
		errors.push("Enter a valid email address. It is never published.");
	}

	const content = clean(body.content, LIMITS.commentMax + 1);
	const minimum = isReply ? LIMITS.replyMin : LIMITS.commentMin;
	if (content.length < minimum) {
		errors.push(
			`Your ${isReply ? "reply" : "comment"} is too short. Make your point in at least ${minimum} characters.`
		);
	} else if (content.length > LIMITS.commentMax) {
		errors.push(`Keep it under ${LIMITS.commentMax} characters.`);
	}

	const letters = content.replace(/[^a-zA-Z]/g, "");
	if (letters.length >= 30) {
		const capitals = letters.replace(/[^A-Z]/g, "").length;
		if (capitals / letters.length > 0.6) {
			errors.push("Please don't write in all capitals.");
		}
	}

	// Links typed into the comment text are held to the same rules.
	for (const found of content.match(URL_IN_TEXT) || []) {
		const result = checkSourceUrl(found);
		if (!result.ok) errors.push(`In your comment text: ${result.reason}`);
	}

	const sources = [];
	const submitted = Array.isArray(body.sources) ? body.sources : [];
	const filled = submitted.filter(
		(s) => s && typeof s === "object" && (clean(s.url, 10) || clean(s.note, 10))
	);
	if (filled.length < LIMITS.sourcesMin) {
		errors.push("Every comment must cite at least one factual source.");
	} else if (filled.length > LIMITS.sourcesMax) {
		errors.push(`Cite no more than ${LIMITS.sourcesMax} sources.`);
	} else {
		const seen = new Set();
		filled.forEach((source, index) => {
			const label = `Source ${index + 1}`;
			const result = checkSourceUrl(source.url);
			if (!result.ok) {
				errors.push(`${label}: ${result.reason}`);
				return;
			}
			if (seen.has(result.url)) {
				errors.push(`${label}: this link is listed twice.`);
				return;
			}
			seen.add(result.url);
			const note = clean(source.note, LIMITS.noteMax + 1);
			if (note.length < LIMITS.noteMin) {
				errors.push(`${label}: say briefly what this source supports.`);
				return;
			}
			if (note.length > LIMITS.noteMax) {
				errors.push(`${label}: keep the note under ${LIMITS.noteMax} characters.`);
				return;
			}
			sources.push({ url: result.url, note });
		});
	}

	if (body.rules_accepted !== true) {
		errors.push("Confirm that you have read the Discussion Standards.");
	}

	if (errors.length) return { errors };
	return {
		errors,
		value: {
			author_name: name,
			author_email: email,
			content,
			sources,
			parent_id: parentId,
		},
	};
}

export function hostOf(url) {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
}
