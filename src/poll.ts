/**
 * 定期実行（Cron）。取りに行く時刻が来たフィードを少しずつ取りに行く。
 * Workers の無料プランは 1 回の実行で CPU 10ms・外へのリクエスト 50 回までなので、全部を一度には取らない
 */
import {
	cleanup,
	dueFeeds,
	insertItemsStatement,
	recordFailure,
	recordSuccess,
	type Feed,
} from "./db.ts";
import { fetchFeed } from "./feed/fetch.ts";

/** 1 回に取りに行くフィードの数 */
export const FEEDS_PER_RUN = 5;

export type PollResult = {
	feedId: number;
	status: "ok" | "not-modified" | "error";
	added?: number;
	error?: string;
};

/** 1 つのフィードを取りに行き、記事を入れて、次に取りに行く時刻を決める */
export async function pollFeed(db: D1Database, feed: Feed, now: number): Promise<PollResult> {
	const result = await fetchFeed(feed.url, { etag: feed.etag, lastModified: feed.last_modified });
	if (result.kind === "error") {
		await recordFailure(db, feed, result.message, now).run();
		return { feedId: feed.id, status: "error", error: result.message };
	}
	if (result.kind === "not-modified") {
		await recordSuccess(db, feed, {}, now).run();
		return { feedId: feed.id, status: "not-modified" };
	}
	const insert = insertItemsStatement(db, feed.id, result.feed.items, now);
	const [, inserted] = await db
		.batch([
			recordSuccess(
				db,
				feed,
				{
					// リダイレクトされたら、次からはその先を取りに行く（別のフィードがもうその URL なら変えない）
					url: result.url !== feed.url ? result.url : undefined,
					title: result.feed.title,
					siteUrl: result.feed.siteUrl,
					etag: result.etag,
					lastModified: result.lastModified,
				},
				now,
			),
			...(insert ? [insert] : []),
		])
		.catch(async (error: unknown) => {
			// URL の重複（UNIQUE）などで書けなかったら、URL は変えずにもう一度
			if (!String(error).includes("UNIQUE")) throw error;
			return db.batch([
				recordSuccess(
					db,
					feed,
					{
						title: result.feed.title,
						siteUrl: result.feed.siteUrl,
						etag: result.etag,
						lastModified: result.lastModified,
					},
					now,
				),
				...(insert ? [insert] : []),
			]);
		});
	return { feedId: feed.id, status: "ok", added: inserted?.meta.changes ?? 0 };
}

export async function poll(
	db: D1Database,
	now = Date.now(),
	limit = FEEDS_PER_RUN,
): Promise<PollResult[]> {
	const feeds = await dueFeeds(db, now, limit);
	const results = await Promise.all(
		feeds.map((feed) =>
			pollFeed(db, feed, now).catch(async (error: unknown) => {
				const message = error instanceof Error ? error.message : String(error);
				await recordFailure(db, feed, message, now).run();
				return { feedId: feed.id, status: "error" as const, error: message };
			}),
		),
	);
	// 掃除は 1 時間に 1 回で十分
	if (new Date(now).getUTCMinutes() < 15) await cleanup(db, now);
	return results;
}
