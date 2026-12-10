-- News: the articles document, and the AI draft generations.
--
-- The "news" document holds every article (drafts included) like any other
-- document: autosave, History and Publish work unchanged. Publications made
-- before it existed simply do not list it; the Worker reads that as
-- "unchanged at revision 1" (cms/worker/src/content.mjs).
INSERT OR IGNORE INTO documents (id, data, rev, updated_at, updated_by)
VALUES ('news', '{"articles":[]}', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL);

-- SHA-256 of what each publication put on the website from News (only the
-- articles marked "On the website"). Editing a draft article changes the
-- document but not this, so it is not offered for publishing: no rebuild
-- (and no Netlify credits) for a change nobody can see. NULL: a publication
-- made before News existed, i.e. no articles.
ALTER TABLE releases ADD COLUMN news_public TEXT;

-- One row per "Generate Draft". It never touches documents or releases:
-- the editor applies the result to the draft, where the client reviews it.
-- input: the material sent (link, caption, video asset id; no file bytes).
-- result: the suggested title, summary and text, as JSON.
-- Rows are pruned after 30 days (cms/worker/src/news.mjs).
CREATE TABLE generations (
  id TEXT PRIMARY KEY,
  article_key TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
  input TEXT NOT NULL,
  model TEXT,
  result TEXT,
  error TEXT,
  usage TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX generations_article ON generations (article_key, created_at);
CREATE INDEX generations_created ON generations (created_at);
