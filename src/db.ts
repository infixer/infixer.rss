/**
 * D1 の読み書き。表は migrations/ を見る
 */
import type { ParsedFeed, ParsedItem } from "./feed/parse.ts";

export type Feed = {
	id: number;
	url: string;
	title: string;
	site_url: string;
	etag: string | null;
	last_modified: string | null;
	next_fetch_at: number;
	failures: number;
	last_error: string;
	fetched_at: number | null;
	created_at: number;
};

export type FeedWithCounts = Feed & { unread: number; total: number };

export type Item = {
	id: number;
	feed_id: number;
	feed_title: string;
	url: string;
	title: string;
	summary: string;
	image: string;
	published_at: number;
	read_at: number | null;
	clipped_at: number | null;
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** 成功したあと次に取りに行くまで */
export const FETCH_INTERVAL = 30 * MINUTE;
/** 失敗が続いたときの間（30 分 → 1 時間 → 2 時間 → … → 1 日） */
export function backoff(failures: number): number {
	return Math.min(FETCH_INTERVAL * 2 ** Math.max(0, failures - 1), DAY);
}

/** 既読でこれより古い記事は消す。フィードに残っていても、これより古い記事は取り込まない（消したものが戻らないように） */
export const RETENTION = 30 * DAY;

/** 1 ページに出す記事の数 */
export const PAGE_SIZE = 50;

// ---------------------------------------------------------------- フィード

export async function listFeeds(db: D1Database): Promise<FeedWithCounts[]> {
	const { results } = await db
		.prepare(
			`SELECT f.*,
				(SELECT count(*) FROM items i WHERE i.feed_id = f.id AND i.read_at IS NULL) AS unread,
				(SELECT count(*) FROM items i WHERE i.feed_id = f.id) AS total
			FROM feeds f ORDER BY f.title COLLATE NOCASE, f.id`,
		)
		.all<FeedWithCounts>();
	return results;
}

export async function getFeed(db: D1Database, id: number): Promise<Feed | null> {
	return db.prepare("SELECT * FROM feeds WHERE id = ?").bind(id).first<Feed>();
}

export async function findFeedByUrl(db: D1Database, url: string): Promise<Feed | null> {
	return db.prepare("SELECT * FROM feeds WHERE url = ?").bind(url).first<Feed>();
}

/** 取りに行く時刻が来たフィード（古い順） */
export async function dueFeeds(db: D1Database, now: number, limit: number): Promise<Feed[]> {
	const { results } = await db
		.prepare("SELECT * FROM feeds WHERE next_fetch_at <= ? ORDER BY next_fetch_at, id LIMIT ?")
		.bind(now, limit)
		.all<Feed>();
	return results;
}

export async function addFeed(
	db: D1Database,
	input: { url: string; feed: ParsedFeed; etag: string | null; lastModified: string | null },
	now: number,
): Promise<number> {
	const row = await db
		.prepare(
			`INSERT INTO feeds (url, title, site_url, etag, last_modified, next_fetch_at, fetched_at, created_at)
			VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
			RETURNING id`,
		)
		.bind(
			input.url,
			input.feed.title || new URL(input.url).hostname,
			input.feed.siteUrl,
			input.etag,
			input.lastModified,
			now + FETCH_INTERVAL,
			now,
		)
		.first<{ id: number }>();
	if (!row) throw new Error("フィードを登録できませんでした");
	await insertItems(db, row.id, input.feed.items, now);
	return row.id;
}

export async function deleteFeed(db: D1Database, id: number): Promise<void> {
	// items は ON DELETE CASCADE だが、D1 で外部キーが効くとは限らないので先に消す
	await db.batch([
		db.prepare("DELETE FROM items WHERE feed_id = ?").bind(id),
		db.prepare("DELETE FROM feeds WHERE id = ?").bind(id),
	]);
}

/** 次の定期実行で取りに行くようにする */
export async function scheduleNow(db: D1Database, id: number): Promise<void> {
	await db.prepare("UPDATE feeds SET next_fetch_at = 0 WHERE id = ?").bind(id).run();
}

/** 取りに行けた。304 のときは result に etag を入れない（前回の ETag をそのまま使う） */
export function recordSuccess(
	db: D1Database,
	feed: Feed,
	result: {
		url?: string;
		title?: string;
		siteUrl?: string;
		etag?: string | null;
		lastModified?: string | null;
	},
	now: number,
): D1PreparedStatement {
	return db
		.prepare(
			`UPDATE feeds SET
				url = coalesce(?2, url),
				title = CASE WHEN ?3 <> '' THEN ?3 ELSE title END,
				site_url = CASE WHEN ?4 <> '' THEN ?4 ELSE site_url END,
				etag = CASE WHEN ?7 THEN ?5 ELSE etag END,
				last_modified = CASE WHEN ?7 THEN ?6 ELSE last_modified END,
				failures = 0, last_error = '', fetched_at = ?8, next_fetch_at = ?9
			WHERE id = ?1`,
		)
		.bind(
			feed.id,
			result.url ?? null,
			result.title ?? "",
			result.siteUrl ?? "",
			result.etag ?? null,
			result.lastModified ?? null,
			"etag" in result ? 1 : 0,
			now,
			now + FETCH_INTERVAL,
		);
}

export function recordFailure(
	db: D1Database,
	feed: Feed,
	message: string,
	now: number,
): D1PreparedStatement {
	const failures = feed.failures + 1;
	return db
		.prepare("UPDATE feeds SET failures = ?2, last_error = ?3, next_fetch_at = ?4 WHERE id = ?1")
		.bind(feed.id, failures, message.slice(0, 200), now + backoff(failures));
}

// ---------------------------------------------------------------- 記事

/** 記事を取り込む。もうあるもの（同じフィード・同じ guid）と、RETENTION より古いものは入れない */
export function insertItemsStatement(
	db: D1Database,
	feedId: number,
	items: ParsedItem[],
	now: number,
): D1PreparedStatement | null {
	const rows = items
		.map((item) => ({ ...item, published: Math.min(item.published ?? now, now) }))
		.filter((item) => item.published >= now - RETENTION);
	if (rows.length === 0) return null;
	return db
		.prepare(
			`INSERT INTO items (feed_id, guid, url, title, summary, image, published_at)
			SELECT ?1, j.value ->> 'guid', j.value ->> 'url', j.value ->> 'title', j.value ->> 'summary',
				j.value ->> 'image', j.value ->> 'published'
			FROM json_each(?2) j WHERE true
			ON CONFLICT (feed_id, guid) DO NOTHING`,
		)
		.bind(feedId, JSON.stringify(rows));
}

async function insertItems(
	db: D1Database,
	feedId: number,
	items: ParsedItem[],
	now: number,
): Promise<void> {
	await insertItemsStatement(db, feedId, items, now)?.run();
}

export type ItemFilter = {
	feedId?: number;
	unreadOnly: boolean;
	before?: { published: number; id: number };
};

/** 記事の一覧（新しい順）。before より古いものを PAGE_SIZE 件 */
export async function listItems(
	db: D1Database,
	filter: ItemFilter,
): Promise<{ items: Item[]; hasMore: boolean }> {
	const where: string[] = [];
	const params: (number | string)[] = [];
	if (filter.unreadOnly) where.push("i.read_at IS NULL");
	if (filter.feedId !== undefined) {
		params.push(filter.feedId);
		where.push(`i.feed_id = ?${params.length}`);
	}
	if (filter.before) {
		params.push(filter.before.published, filter.before.id);
		where.push(
			`(i.published_at < ?${params.length - 1} OR (i.published_at = ?${params.length - 1} AND i.id < ?${params.length}))`,
		);
	}
	params.push(PAGE_SIZE + 1);
	const { results } = await db
		.prepare(
			`SELECT i.id, i.feed_id, f.title AS feed_title, i.url, i.title, i.summary, i.image,
				i.published_at, i.read_at, i.clipped_at
			FROM items i JOIN feeds f ON f.id = i.feed_id
			${where.length ? `WHERE ${where.join(" AND ")}` : ""}
			ORDER BY i.published_at DESC, i.id DESC
			LIMIT ?${params.length}`,
		)
		.bind(...params)
		.all<Item>();
	return { items: results.slice(0, PAGE_SIZE), hasMore: results.length > PAGE_SIZE };
}

export async function unreadCount(db: D1Database): Promise<number> {
	const row = await db
		.prepare("SELECT count(*) AS n FROM items WHERE read_at IS NULL")
		.first<{ n: number }>();
	return row?.n ?? 0;
}

export async function getItem(db: D1Database, id: number): Promise<Item | null> {
	return db
		.prepare(
			`SELECT i.id, i.feed_id, f.title AS feed_title, i.url, i.title, i.summary, i.image,
				i.published_at, i.read_at, i.clipped_at
			FROM items i JOIN feeds f ON f.id = i.feed_id WHERE i.id = ?`,
		)
		.bind(id)
		.first<Item>();
}

export async function setRead(
	db: D1Database,
	id: number,
	read: boolean,
	now: number,
): Promise<boolean> {
	const result = await db
		.prepare(
			"UPDATE items SET read_at = CASE WHEN ?2 THEN coalesce(read_at, ?3) ELSE NULL END WHERE id = ?1",
		)
		.bind(id, read ? 1 : 0, now)
		.run();
	return result.meta.changes > 0;
}

/**
 * 画面に出ていた分までをまとめて既読にする。
 * 開いているあいだに届いた新しい記事まで既読にしないよう、ids で出ていたものだけを指す
 */
export async function markRead(db: D1Database, ids: number[], now: number): Promise<number> {
	if (ids.length === 0) return 0;
	const result = await db
		.prepare(
			"UPDATE items SET read_at = ?2 WHERE read_at IS NULL AND id IN (SELECT value FROM json_each(?1))",
		)
		.bind(JSON.stringify(ids), now)
		.run();
	return result.meta.changes;
}

/** 既読で RETENTION より古い記事を消す */
export async function cleanup(db: D1Database, now: number): Promise<number> {
	const result = await db
		.prepare("DELETE FROM items WHERE read_at IS NOT NULL AND published_at < ?")
		.bind(now - RETENTION)
		.run();
	return result.meta.changes;
}
