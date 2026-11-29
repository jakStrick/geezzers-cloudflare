-- Video posts, cited sources, and moderated discussion.

-- Posts: the uploaded video and its thumbnail live in R2; these are the object keys.
ALTER TABLE posts ADD COLUMN video_key TEXT;
ALTER TABLE posts ADD COLUMN video_type TEXT;
ALTER TABLE posts ADD COLUMN video_size INTEGER;
ALTER TABLE posts ADD COLUMN thumbnail_key TEXT;
ALTER TABLE posts ADD COLUMN duration_seconds INTEGER;

-- The author's own citations for each video.
CREATE TABLE post_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_post_sources_post_id ON post_sources(post_id);

-- Comments: moderation bookkeeping.
ALTER TABLE comments ADD COLUMN rejection_reason TEXT;
ALTER TABLE comments ADD COLUMN rules_accepted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comments ADD COLUMN ip_hash TEXT;
ALTER TABLE comments ADD COLUMN reviewed_at TEXT;
CREATE INDEX idx_comments_status ON comments(status);
CREATE INDEX idx_comments_ip_hash ON comments(ip_hash, created_at);

-- The sources a commenter cites. Every comment must have at least one.
CREATE TABLE comment_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    note TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_comment_sources_comment_id ON comment_sources(comment_id);

-- Failed admin sign-ins, used to slow down password guessing.
CREATE TABLE login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip_hash TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_login_attempts_ip ON login_attempts(ip_hash, created_at);

-- The old placeholder articles have no video. Hide them (nothing is deleted);
-- they can be edited and published again from the admin page.
UPDATE posts SET status = 'draft' WHERE video_key IS NULL;
