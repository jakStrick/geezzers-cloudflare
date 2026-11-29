// Shared by every public page: navigation, footer, and small helpers.

// ---------- Building page elements safely ----------
// h("a", { class: "x", href: "/y" }, "text") creates <a class="x" href="/y">text</a>.
// Text is always inserted as text, never as HTML, so visitor input can't inject markup.
export function h(tag, props, ...children) {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(props || {})) {
		if (value === null || value === undefined || value === false) continue;
		if (key === "class") node.className = value;
		else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
		else if (key in node) node[key] = value;
		else node.setAttribute(key, value === true ? "" : value);
	}
	for (const child of children.flat()) {
		if (child === null || child === undefined || child === false) continue;
		node.append(child);
	}
	return node;
}

// ---------- Talking to the API ----------
export class ApiError extends Error {
	constructor(message, status, details) {
		super(message);
		this.status = status;
		this.details = Array.isArray(details) ? details : [];
	}
}

export async function api(path, options = {}) {
	const init = { method: options.method || "GET", headers: {}, credentials: "same-origin" };
	if (options.body !== undefined) {
		init.headers["Content-Type"] = "application/json";
		init.body = JSON.stringify(options.body);
	}
	let response;
	try {
		response = await fetch("/api" + path, init);
	} catch {
		throw new ApiError("Could not reach the server. Check your connection and try again.", 0);
	}
	let data = null;
	try {
		data = await response.json();
	} catch {
		// Not JSON; handled below.
	}
	if (!response.ok) {
		throw new ApiError(
			data?.error || `The request failed (${response.status}).`,
			response.status,
			data?.details
		);
	}
	return data;
}

// ---------- Formatting ----------
export function formatDate(iso) {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

export function timeAgo(iso) {
	const date = new Date(iso);
	const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
	if (Number.isNaN(minutes)) return "";
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
	const days = Math.floor(hours / 24);
	if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
	return formatDate(iso);
}

export function formatDuration(seconds) {
	if (!seconds || seconds < 0) return "";
	const total = Math.round(seconds);
	const hrs = Math.floor(total / 3600);
	const mins = Math.floor((total % 3600) / 60);
	const secs = String(total % 60).padStart(2, "0");
	return hrs ? `${hrs}:${String(mins).padStart(2, "0")}:${secs}` : `${mins}:${secs}`;
}

export function plural(count, word) {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}

// Turns plain text into paragraphs, with any web addresses made clickable.
export function textToParagraphs(text) {
	return String(text || "")
		.split(/\n\s*\n/)
		.map((block) => block.trim())
		.filter(Boolean)
		.map((block) => h("p", null, linkify(block)));
}

function linkify(text) {
	const pieces = [];
	const pattern = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		const url = match[0].replace(/[.,;:!?]+$/, "");
		pieces.push(text.slice(last, match.index));
		pieces.push(externalLink(url, url));
		last = match.index + url.length;
	}
	pieces.push(text.slice(last));
	return pieces;
}

export function externalLink(url, label, className) {
	return h("a", {
		href: url,
		target: "_blank",
		rel: "noopener noreferrer nofollow ugc",
		class: className,
	}, label);
}

// ---------- Page furniture ----------
async function loadPartial(placeholderId, name) {
	const placeholder = document.getElementById(placeholderId);
	if (!placeholder) return null;
	try {
		const response = await fetch(`/assets/templates/${name}.html?v=2`);
		if (response.ok) placeholder.innerHTML = await response.text();
	} catch {
		// The page still works without the shared piece.
	}
	return placeholder;
}

function initNavigation() {
	const button = document.getElementById("hamburger");
	const links = document.getElementById("nav-links");
	if (!button || !links) return;

	const setOpen = (open) => {
		links.classList.toggle("active", open);
		button.classList.toggle("active", open);
		button.setAttribute("aria-expanded", String(open));
		document.body.classList.toggle("menu-open", open);
	};
	button.addEventListener("click", () => setOpen(!links.classList.contains("active")));
	links.addEventListener("click", (event) => {
		if (event.target.closest("a")) setOpen(false);
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") setOpen(false);
	});

	// Mark the link for the page we're on.
	const here = location.pathname.replace(/\/$/, "") || "/";
	for (const link of links.querySelectorAll("a")) {
		const target = new URL(link.href);
		if (target.origin !== location.origin) continue;
		const path = target.pathname.replace(/\/$/, "") || "/";
		const onVideos = path === "/" && (here === "/" || here.startsWith("/post/"));
		if (path === here || onVideos) link.setAttribute("aria-current", "page");
	}
}

function showDate() {
	const element = document.getElementById("current-date");
	if (!element) return;
	element.textContent = new Date().toLocaleDateString("en-US", {
		weekday: "long",
		year: "numeric",
		month: "long",
		day: "numeric",
	});
}

export const layoutReady = (async () => {
	showDate();
	const [, , footer] = await Promise.all([
		loadPartial("navbar-placeholder", "navbar").then(initNavigation),
		loadPartial("hero-placeholder", "hero"),
		loadPartial("footer-placeholder", "footer"),
	]);
	const year = footer?.querySelector("#footer-year");
	if (year) year.textContent = new Date().getFullYear();
})();
