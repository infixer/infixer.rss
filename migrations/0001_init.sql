-- 読んでいるフィード
CREATE TABLE feeds (
	id INTEGER PRIMARY KEY,
	url TEXT NOT NULL UNIQUE,            -- フィードの URL（リダイレクト先に書き換える）
	title TEXT NOT NULL,
	site_url TEXT NOT NULL DEFAULT '',
	etag TEXT,                           -- 条件付き GET 用
	last_modified TEXT,
	next_fetch_at INTEGER NOT NULL DEFAULT 0, -- 次に取りに行く時刻（unix ms。失敗が続いたら間を延ばす）
	failures INTEGER NOT NULL DEFAULT 0,
	last_error TEXT NOT NULL DEFAULT '', -- 最後に失敗したわけ（成功したら空）
	fetched_at INTEGER,                  -- 最後に取りに行けた時刻
	created_at INTEGER NOT NULL
);
CREATE INDEX feeds_next_fetch ON feeds (next_fetch_at);

-- 記事。読んだら要らないので、既読で古いものは定期実行のついでに消す
CREATE TABLE items (
	id INTEGER PRIMARY KEY,
	feed_id INTEGER NOT NULL REFERENCES feeds (id) ON DELETE CASCADE,
	guid TEXT NOT NULL,                  -- <guid> / <id>、なければ link
	url TEXT NOT NULL,
	title TEXT NOT NULL,
	summary TEXT NOT NULL DEFAULT '',    -- 抜粋（HTML を落として 300 字ほど）
	image TEXT NOT NULL DEFAULT '',
	published_at INTEGER NOT NULL,       -- 無ければ見つけた時刻
	read_at INTEGER,                     -- 既読
	clipped_at INTEGER,                  -- 庭に拾った
	UNIQUE (feed_id, guid)
);
CREATE INDEX items_unread ON items (published_at DESC) WHERE read_at IS NULL;
CREATE INDEX items_feed ON items (feed_id, published_at DESC);
