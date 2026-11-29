// Admin page: sign in, moderate comments, and create or edit video posts.

import { h, api, ApiError, formatDate, formatDuration, timeAgo, plural } from "./site.js?v=4";

const $ = (id) => document.getElementById(id);

const REJECT_REASONS = [
	"No factual source for the claim",
	"Source does not support the claim",
	"Source is not credible",
	"Off-topic",
	"Uncivil or a personal attack",
	"Spam or advertising",
	"Other",
];

// ---------- Small helpers ----------
let toastTimer;
function toast(message) {
	const box = $("toast");
	box.textContent = message;
	box.hidden = false;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => (box.hidden = true), 4000);
}

function showNotice(box, message, details = []) {
	box.replaceChildren(h("strong", null, message));
	if (details.length) box.append(h("ul", null, details.map((d) => h("li", null, d))));
	box.hidden = false;
}

// Any admin call can discover that the session has ended.
async function adminApi(path, options) {
	try {
		return await api(path, options);
	} catch (error) {
		if (error.status === 401 && !path.endsWith("/login")) showLogin();
		throw error;
	}
}

// A two-step button: first click asks, second click does it. No pop-up dialogs.
function confirmButton(label, confirmLabel, className, action) {
	const button = h("button", { type: "button", class: className }, label);
	let armed = false;
	let timer;
	button.addEventListener("click", async () => {
		if (!armed) {
			armed = true;
			button.textContent = confirmLabel;
			timer = setTimeout(() => {
				armed = false;
				button.textContent = label;
			}, 4000);
			return;
		}
		clearTimeout(timer);
		button.disabled = true;
		try {
			await action();
		} catch (error) {
			toast(error.message);
			button.disabled = false;
			armed = false;
			button.textContent = label;
		}
	});
	return button;
}

function formatBytes(bytes) {
	if (!bytes) return "";
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
	return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

// ---------- Sign in / out ----------
// The bot check on the sign-in form. Only present when the site has Turnstile on.
const loginCheck = { siteKey: null, widgetId: null, token: null, started: false };

async function startLoginCheck() {
	if (loginCheck.started) return;
	loginCheck.started = true;
	try {
		const config = await api("/config");
		if (!config.turnstileSiteKey) return;
		loginCheck.siteKey = config.turnstileSiteKey;
		const script = document.createElement("script");
		script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
		script.async = true;
		script.onload = () => {
			loginCheck.widgetId = window.turnstile.render("#login-turnstile", {
				sitekey: loginCheck.siteKey,
				action: "login",
				theme: "light",
				size: "flexible",
				callback: (token) => (loginCheck.token = token),
				"expired-callback": () => (loginCheck.token = null),
				"error-callback": () => (loginCheck.token = null),
			});
		};
		script.onerror = () => showNotice($("login-error"), "The bot check could not load. Check your connection or ad blocker and reload.");
		document.head.append(script);
	} catch {
		loginCheck.started = false; // try again next time the form is shown
	}
}

function resetLoginCheck() {
	// Each token works once, so get a fresh one after every attempt.
	loginCheck.token = null;
	if (loginCheck.widgetId !== null && window.turnstile) window.turnstile.reset(loginCheck.widgetId);
}

function showLogin() {
	$("app-view").hidden = true;
	$("login-view").hidden = false;
	$("login-form").username.focus();
	startLoginCheck();
}

function showApp() {
	$("login-view").hidden = true;
	$("app-view").hidden = false;
	showTab("moderation");
}

$("login-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const errorBox = $("login-error");
	errorBox.hidden = true;
	if (loginCheck.siteKey && !loginCheck.token) {
		showNotice(errorBox, "Please wait for the bot check to finish, then sign in.");
		return;
	}
	const button = form.querySelector("button");
	button.disabled = true;
	try {
		await api("/admin/login", {
			method: "POST",
			body: {
				username: form.username.value,
				password: form.password.value,
				turnstile_token: loginCheck.token,
			},
		});
		form.reset();
		showApp();
	} catch (error) {
		showNotice(errorBox, error.message);
	} finally {
		button.disabled = false;
		resetLoginCheck();
	}
});

$("logout").addEventListener("click", async () => {
	await api("/admin/logout", { method: "POST", body: {} }).catch(() => {});
	showLogin();
});

// ---------- Tabs ----------
let currentTab = null;

function showTab(name) {
	currentTab = name;
	for (const section of ["moderation", "posts", "editor"]) {
		$(`tab-${section}`).hidden = section !== name;
	}
	for (const tab of document.querySelectorAll(".tab")) {
		tab.classList.toggle("active", tab.dataset.tab === (name === "editor" ? "posts" : name));
	}
	if (name === "moderation") loadComments();
	if (name === "posts") loadPosts();
	loadStats();
}

for (const tab of document.querySelectorAll(".tab")) {
	tab.addEventListener("click", async () => {
		if (currentTab === "editor") await leaveEditor();
		showTab(tab.dataset.tab);
	});
}

async function loadStats() {
	try {
		const { comments } = await adminApi("/admin/stats");
		for (const key of ["pending", "approved", "rejected", "total"]) {
			$(`count-${key}`).textContent = `(${comments[key]})`;
		}
		const badge = $("pending-badge");
		badge.textContent = comments.pending;
		badge.hidden = comments.pending === 0;
		document.title = comments.pending ? `(${comments.pending}) Geezzers Admin` : "Geezzers Admin";
	} catch {
		// The next action will surface any real problem.
	}
}

// ---------- Moderation ----------
let commentFilter = "pending";

function commentCard(comment) {
	const actions = h("div", { class: "card-actions" });
	const card = h(
		"article",
		{ class: "card" },
		h(
			"div",
			{ class: "card-head" },
			h("span", { class: "card-author" }, comment.author_name),
			comment.author_email &&
				h("a", { class: "card-meta", href: `mailto:${comment.author_email}` }, comment.author_email),
			h("span", { class: `status-pill status-${comment.status}` }, comment.status),
			h("span", { class: "card-time", title: new Date(comment.created_at).toLocaleString() }, timeAgo(comment.created_at))
		),
		h(
			"div",
			{ class: "card-meta" },
			"On: ",
			comment.post_slug && comment.post_published
				? h("a", { href: `/post/${comment.post_slug}`, target: "_blank", rel: "noopener" }, comment.post_title)
				: comment.post_title || "a deleted post"
		),
		comment.reply_to &&
			h(
				"div",
				{ class: "reply-context" },
				h("strong", null, `In reply to ${comment.reply_to.author_name}: `),
				comment.reply_to.excerpt
			),
		h("div", { class: "card-content" }, comment.content),
		h(
			"div",
			{ class: "card-sources" },
			h("h3", null, comment.sources.length ? "Sources to check" : "No sources (posted before the standards)"),
			h(
				"ol",
				null,
				comment.sources.map((source) =>
					h(
						"li",
						null,
						h("a", { href: source.url, target: "_blank", rel: "noopener noreferrer" }, source.url),
						h("span", { class: "source-note" }, `Claims it supports: ${source.note}`)
					)
				)
			)
		),
		comment.status === "rejected" &&
			comment.rejection_reason &&
			h("div", { class: "reject-reason" }, `Rejected: ${comment.rejection_reason}`),
		actions
	);

	const setStatus = async (status, reason) => {
		await adminApi(`/admin/comments/${comment.id}`, {
			method: "PATCH",
			body: { status, rejection_reason: reason },
		});
		toast(status === "approved" ? "Comment published." : "Comment rejected.");
		loadComments();
		loadStats();
	};

	if (comment.status !== "approved") {
		actions.append(
			h("button", {
				type: "button",
				class: "btn btn-approve",
				onclick: (event) => {
					event.currentTarget.disabled = true;
					setStatus("approved").catch((error) => toast(error.message));
				},
			}, "Approve and publish")
		);
	}
	if (comment.status !== "rejected") {
		const reasons = h(
			"select",
			{ "aria-label": "Reason for rejecting" },
			h("option", { value: "" }, "Reject because…"),
			REJECT_REASONS.map((reason) => h("option", { value: reason }, reason))
		);
		reasons.addEventListener("change", () => {
			if (!reasons.value) return;
			reasons.disabled = true;
			setStatus("rejected", reasons.value).catch((error) => {
				toast(error.message);
				reasons.disabled = false;
			});
		});
		actions.append(reasons);
	}
	actions.append(
		confirmButton("Delete", "Click again to delete for good", "btn btn-danger", async () => {
			await adminApi(`/admin/comments/${comment.id}`, { method: "DELETE" });
			toast("Comment deleted.");
			loadComments();
			loadStats();
		})
	);
	return card;
}

async function loadComments() {
	for (const button of document.querySelectorAll(".filter")) {
		button.classList.toggle("active", button.dataset.status === commentFilter);
	}
	const list = $("comment-list");
	try {
		const { comments } = await adminApi(`/admin/comments?status=${commentFilter}`);
		const emptyText = {
			pending: "Nothing is waiting for review.",
			approved: "No comments have been published yet.",
			rejected: "No comments have been rejected.",
			all: "There are no comments yet.",
		}[commentFilter];
		list.replaceChildren(
			...(comments.length ? comments.map(commentCard) : [h("div", { class: "empty" }, emptyText)])
		);
	} catch (error) {
		list.replaceChildren(h("div", { class: "notice notice-error" }, error.message));
	}
}

$("comment-filters").addEventListener("click", (event) => {
	const button = event.target.closest(".filter");
	if (!button) return;
	commentFilter = button.dataset.status;
	loadComments();
});
$("refresh-comments").addEventListener("click", () => {
	loadComments();
	loadStats();
});

// Check for new comments every minute while the queue is on screen.
setInterval(() => {
	if (!$("app-view").hidden && currentTab === "moderation" && !document.hidden) {
		loadStats();
		if (commentFilter === "pending") loadComments();
	}
}, 60000);

// ---------- Post list ----------
function postRow(post) {
	const details = [
		post.status === "published" ? `Published ${formatDate(post.published_at)}` : `Last saved ${formatDate(post.updated_at)}`,
		post.video_key ? formatDuration(post.duration_seconds) || "Video uploaded" : "No video yet",
		plural(post.approved_comments, "published comment"),
		post.pending_comments ? `${post.pending_comments} waiting for review` : null,
	].filter(Boolean);

	return h(
		"article",
		{ class: "post-row" },
		post.thumbnail_url
			? h("img", { class: "post-thumb", src: post.thumbnail_url, alt: "" })
			: h("div", { class: "post-thumb" }),
		h(
			"div",
			null,
			h("span", { class: `status-pill status-${post.status}` }, post.status),
			h("div", { class: "post-title" }, post.title),
			h("div", { class: "card-meta" }, details.join(" · "))
		),
		h(
			"div",
			{ class: "card-actions" },
			post.status === "published" &&
				h("a", { class: "btn btn-quiet", href: `/post/${post.slug}`, target: "_blank", rel: "noopener" }, "View"),
			h("button", { type: "button", class: "btn btn-secondary", onclick: () => openEditor(post.id) }, "Edit"),
			confirmButton("Delete", "Click again: deletes video and comments", "btn btn-danger", async () => {
				await adminApi(`/admin/posts/${post.id}`, { method: "DELETE" });
				toast("Post deleted.");
				loadPosts();
				loadStats();
			})
		)
	);
}

async function loadPosts() {
	const list = $("post-list");
	try {
		const { posts } = await adminApi("/admin/posts");
		list.replaceChildren(
			...(posts.length
				? posts.map(postRow)
				: [h("div", { class: "empty" }, "No posts yet. Choose “New video post” to add your first video.")])
		);
	} catch (error) {
		list.replaceChildren(h("div", { class: "notice notice-error" }, error.message));
	}
}

$("new-post").addEventListener("click", () => openEditor(null));

// ---------- Uploading to storage ----------
function sendPart(url, chunk, onProgress, signal) {
	return new Promise((resolve, reject) => {
		const request = new XMLHttpRequest();
		request.open("PUT", url);
		request.setRequestHeader("Content-Type", "application/octet-stream");
		request.upload.onprogress = (event) => onProgress(event.loaded);
		request.onload = () => {
			let data = null;
			try {
				data = JSON.parse(request.responseText);
			} catch {
				// handled below
			}
			if (request.status >= 200 && request.status < 300 && data) resolve(data);
			else reject(new ApiError(data?.error || `Upload failed (${request.status}).`, request.status));
		};
		request.onerror = () => reject(new ApiError("The connection dropped during the upload.", 0));
		request.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
		signal?.addEventListener("abort", () => request.abort(), { once: true });
		request.send(chunk);
	});
}

// Sends a file to storage in parts. Each part is retried a few times, so a
// brief network hiccup does not ruin a long upload.
async function uploadFile(file, kind, onProgress = () => {}, signal) {
	const upload = await adminApi("/admin/uploads", {
		method: "POST",
		body: { kind, contentType: file.type, size: file.size },
	});
	const query = (part) =>
		`/api/admin/uploads/part?key=${encodeURIComponent(upload.key)}&uploadId=${encodeURIComponent(upload.uploadId)}&partNumber=${part}`;
	const total = Math.max(1, Math.ceil(file.size / upload.partSize));
	const parts = [];

	try {
		for (let number = 1; number <= total; number++) {
			const start = (number - 1) * upload.partSize;
			const chunk = file.slice(start, start + upload.partSize);
			for (let attempt = 1; ; attempt++) {
				try {
					parts.push(await sendPart(query(number), chunk, (sent) => onProgress((start + sent) / file.size), signal));
					break;
				} catch (error) {
					const retryable = error instanceof ApiError && (error.status === 0 || error.status >= 500);
					if (!retryable || attempt >= 4) throw error;
					await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
				}
			}
		}
		onProgress(1);
		return await adminApi("/admin/uploads/complete", {
			method: "POST",
			body: { key: upload.key, uploadId: upload.uploadId, parts },
		});
	} catch (error) {
		api("/admin/uploads/abort", { method: "POST", body: { key: upload.key, uploadId: upload.uploadId } }).catch(() => {});
		throw error;
	}
}

function discardUpload(key) {
	if (key) api("/admin/uploads/discard", { method: "POST", body: { key } }).catch(() => {});
}

// ---------- Post editor ----------
const postForm = $("post-form");
const preview = $("video-preview");
let editor = null;

function newEditorState(post) {
	return {
		id: post?.id ?? null,
		status: post?.status ?? "draft",
		videoKey: post?.video_key ?? null,
		savedVideoKey: post?.video_key ?? null,
		thumbKey: post?.thumbnail_key ?? null,
		thumbBlob: null, // a new thumbnail waiting to be uploaded on save
		thumbChosenByHand: Boolean(post?.thumbnail_key),
		duration: post?.duration_seconds ?? null,
		uploading: null, // AbortController while a video upload is running
		objectUrls: [],
	};
}

function postSourceRow(source = {}) {
	const row = h(
		"div",
		{ class: "post-source-row" },
		h("input", { type: "text", class: "ps-title", maxLength: 200, value: source.title || "", placeholder: "Name of the source", "aria-label": "Name of the source" }),
		h("input", { type: "url", class: "ps-url", maxLength: 500, value: source.url || "", placeholder: "https://…", "aria-label": "Link to the source" }),
		h("button", { type: "button", class: "btn btn-secondary", "aria-label": "Remove this source", title: "Remove this source", onclick: () => row.remove() }, "×")
	);
	return row;
}

function setThumbPreview(url, info) {
	$("thumb-preview").src = url;
	$("thumb-preview").hidden = false;
	$("thumb-info").textContent = info;
}

function setEditorStatus() {
	const pill = $("editor-status");
	pill.textContent = editor.id ? editor.status : "";
	pill.className = `status-pill status-${editor.status}`;
	$("publish").textContent = editor.status === "published" ? "Save changes" : "Publish";
	$("save-draft").textContent = editor.status === "published" ? "Unpublish (back to draft)" : "Save as draft";
}

async function openEditor(id) {
	let post = null;
	if (id) {
		try {
			({ post } = await adminApi(`/admin/posts/${id}`));
		} catch (error) {
			toast(error.message);
			return;
		}
	}
	editor = newEditorState(post);

	postForm.reset();
	postForm.elements.title.value = post?.title ?? "";
	postForm.elements.excerpt.value = post?.excerpt ?? "";
	postForm.elements.content.value = post?.content ?? "";
	postForm.elements.category.value = post?.category ?? "";
	postForm.elements.slug.value = post?.slug ?? "";
	$("editor-heading").textContent = post ? "Edit video post" : "New video post";
	$("editor-errors").hidden = true;
	$("upload-progress").hidden = true;

	$("post-source-rows").replaceChildren(
		...(post?.sources?.length ? post.sources.map(postSourceRow) : [postSourceRow()])
	);

	preview.removeAttribute("src");
	preview.hidden = !post?.video_url;
	if (post?.video_url) {
		preview.src = post.video_url;
		$("video-info").textContent = [formatDuration(post.duration_seconds), formatBytes(post.video_size)].filter(Boolean).join(" · ") || "Video uploaded.";
		$("video-button-text").textContent = "Replace video";
	} else {
		preview.load();
		$("video-info").textContent = "No video yet.";
		$("video-button-text").textContent = "Choose video file";
	}
	$("capture-frame").disabled = !post?.video_url;

	$("thumb-preview").hidden = true;
	$("thumb-info").textContent = "Taken from the video automatically.";
	if (post?.thumbnail_url) setThumbPreview(post.thumbnail_url, "Current thumbnail.");

	setEditorStatus();
	showTab("editor");
	postForm.elements.title.focus();
}

// Leaving without saving: stop any upload and remove files that were never attached.
async function leaveEditor() {
	if (!editor) return;
	editor.uploading?.abort();
	if (editor.videoKey && editor.videoKey !== editor.savedVideoKey) discardUpload(editor.videoKey);
	editor.objectUrls.forEach((url) => URL.revokeObjectURL(url));
	preview.pause();
	preview.removeAttribute("src");
	preview.load();
	editor = null;
}

$("editor-cancel").addEventListener("click", async () => {
	await leaveEditor();
	showTab("posts");
});
$("add-post-source").addEventListener("click", () => $("post-source-rows").append(postSourceRow()));

// Grabs the frame currently showing in the preview player as a JPEG.
function captureFrame() {
	return new Promise((resolve) => {
		if (!preview.videoWidth) return resolve(null);
		const scale = Math.min(1, 1280 / preview.videoWidth);
		const canvas = document.createElement("canvas");
		canvas.width = Math.round(preview.videoWidth * scale);
		canvas.height = Math.round(preview.videoHeight * scale);
		try {
			canvas.getContext("2d").drawImage(preview, 0, 0, canvas.width, canvas.height);
			canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.85);
		} catch {
			resolve(null);
		}
	});
}

async function useFrameAsThumbnail(byHand) {
	const blob = await captureFrame();
	if (!blob || !editor) return;
	editor.thumbBlob = blob;
	editor.thumbChosenByHand = byHand;
	const url = URL.createObjectURL(blob);
	editor.objectUrls.push(url);
	setThumbPreview(url, byHand ? "Frame from the video. Saved when you save the post." : "Taken from the video automatically. Pause on a better moment and use the button below to change it.");
}

$("capture-frame").addEventListener("click", () => useFrameAsThumbnail(true));

$("thumb-file").addEventListener("change", (event) => {
	const file = event.target.files[0];
	event.target.value = "";
	if (!file || !editor) return;
	if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
		toast("Thumbnails must be JPG, PNG or WebP.");
		return;
	}
	if (file.size > 5 * 1024 * 1024) {
		toast("Thumbnails can be up to 5 MB.");
		return;
	}
	editor.thumbBlob = file;
	editor.thumbChosenByHand = true;
	const url = URL.createObjectURL(file);
	editor.objectUrls.push(url);
	setThumbPreview(url, "Your image. Saved when you save the post.");
});

$("video-file").addEventListener("change", async (event) => {
	const file = event.target.files[0];
	event.target.value = "";
	if (!file || !editor) return;
	const session = editor;

	if (!["video/mp4", "video/webm", "video/x-m4v"].includes(file.type)) {
		showNotice($("editor-errors"), "That video format is not supported.", [
			"Export the video as MP4 (H.264 video, AAC audio) and choose it again.",
		]);
		return;
	}
	$("editor-errors").hidden = true;

	// Stop an upload already in flight and drop a file that was never saved.
	session.uploading?.abort();
	if (session.videoKey && session.videoKey !== session.savedVideoKey) discardUpload(session.videoKey);
	session.videoKey = null;

	// Show the video straight from the computer while it uploads.
	const localUrl = URL.createObjectURL(file);
	session.objectUrls.push(localUrl);
	preview.hidden = false;
	preview.src = localUrl;
	$("capture-frame").disabled = false;
	preview.addEventListener(
		"loadedmetadata",
		() => {
			if (editor !== session) return;
			session.duration = Number.isFinite(preview.duration) ? Math.round(preview.duration) : null;
			if (!session.thumbChosenByHand) {
				preview.addEventListener("seeked", () => editor === session && useFrameAsThumbnail(false), { once: true });
				preview.currentTime = Math.min(3, (preview.duration || 0) / 4);
			}
		},
		{ once: true }
	);

	const controller = new AbortController();
	session.uploading = controller;
	$("upload-progress").hidden = false;
	$("upload-bar").value = 0;
	$("video-info").textContent = `${file.name} · ${formatBytes(file.size)}`;
	$("video-button-text").textContent = "Choose a different video";

	try {
		const result = await uploadFile(
			file,
			"video",
			(fraction) => {
				if (editor !== session || session.uploading !== controller) return;
				$("upload-bar").value = fraction;
				$("upload-text").textContent = `Uploading… ${Math.floor(fraction * 100)}%`;
			},
			controller.signal
		);
		if (editor !== session || session.uploading !== controller) {
			discardUpload(result.key); // finished after the editor moved on
			return;
		}
		session.videoKey = result.key;
		session.uploading = null;
		$("upload-text").textContent = "Uploaded. Save the post to keep it.";
	} catch (error) {
		if (error.name === "AbortError" || editor !== session || session.uploading !== controller) return;
		session.uploading = null;
		$("upload-progress").hidden = true;
		showNotice($("editor-errors"), "The video did not upload.", [error.message]);
	}
});

async function savePost(status) {
	if (!editor) return;
	const session = editor;
	const errors = $("editor-errors");
	errors.hidden = true;

	if (session.uploading) {
		showNotice(errors, "The video is still uploading.", ["Wait for the upload to finish, then save."]);
		return;
	}

	const buttons = [$("save-draft"), $("publish")];
	buttons.forEach((button) => (button.disabled = true));
	try {
		if (session.thumbBlob) {
			const uploaded = await uploadFile(session.thumbBlob, "thumbnail");
			session.thumbKey = uploaded.key;
			session.thumbBlob = null;
		}

		const body = {
			title: postForm.elements.title.value,
			slug: postForm.elements.slug.value,
			excerpt: postForm.elements.excerpt.value,
			content: postForm.elements.content.value,
			category: postForm.elements.category.value,
			status,
			video_key: session.videoKey,
			thumbnail_key: session.thumbKey,
			duration_seconds: session.duration,
			sources: [...$("post-source-rows").children].map((row) => ({
				title: row.querySelector(".ps-title").value,
				url: row.querySelector(".ps-url").value,
			})),
		};
		const { post } = session.id
			? await adminApi(`/admin/posts/${session.id}`, { method: "PUT", body })
			: await adminApi("/admin/posts", { method: "POST", body });

		// Everything is attached to the saved post now, so nothing to clean up on exit.
		session.savedVideoKey = post.video_key;
		session.videoKey = post.video_key;
		await leaveEditor();
		toast(post.status === "published" ? "Published. It is live on the site." : "Saved as a draft. Only you can see it.");
		showTab("posts");
	} catch (error) {
		showNotice(errors, error.message, error.details || []);
		errors.scrollIntoView({ block: "nearest", behavior: "smooth" });
	} finally {
		buttons.forEach((button) => (button.disabled = false));
	}
}

$("save-draft").addEventListener("click", () => savePost("draft"));
$("publish").addEventListener("click", () => savePost("published"));
postForm.addEventListener("submit", (event) => event.preventDefault());

// Warn before closing the tab in the middle of an upload.
window.addEventListener("beforeunload", (event) => {
	if (editor?.uploading) event.preventDefault();
});

// ---------- Start ----------
(async () => {
	try {
		const { authenticated } = await api("/admin/session");
		if (authenticated) showApp();
		else showLogin();
	} catch {
		showLogin();
	}
})();
