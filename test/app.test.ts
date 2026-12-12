import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { addFeed, backoff, cleanup, getFeed, listItems, RETENTION } from "../src/db.ts";
import { poll } from "../src/poll.ts";

const NOW = Date.parse("2026-12-12T03:00:00Z");
const HOUR = 3_600_000;

function rss(items: { guid: string; title: string; date: number }[]) {
	return `<rss version="2.0"><channel><title>テスト</title><link>https://feed.test/</link>${items
		.map(
			(item) =>
				`<item><title>${item.title}</title><link>https://feed.test/${item.guid}</link><guid>${item.guid}</guid><pubDate>${new Date(item.date).toUTCString()}</pubDate></item>`,
		)
		.join("")}</channel></rss>`;
}

async function seedFeed(items = [{ guid: "a", title: "A", date: NOW - HOUR }]) {
	const xml = rss(items);
	const { parseFeed } = await import("../src/feed/parse.ts");
	const feed = parseFeed(xml, "https://feed.test/rss")!;
	return addFeed(
		env.DB,
		{ url: "https://feed.test/rss", feed, etag: '"v1"', lastModified: null },
		NOW,
	);
}

beforeEach(async () => {
	await env.DB.batch([env.DB.prepare("DELETE FROM items"), env.DB.prepare("DELETE FROM feeds")]);
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe("Access", () => {
	it("JWT が無ければ 403（本番のホスト名）", async () => {
		const response = await exports.default.fetch("https://rss.infixer.link/");
		expect(response.status).toBe(403);
	});

	it("ACCESS_AUD が空なら、偽の JWT でも 403", async () => {
		const response = await exports.default.fetch("https://rss.infixer.link/", {
			headers: { "cf-access-jwt-assertion": "x.y.z" },
		});
		expect(response.status).toBe(403);
	});
});

describe("画面", () => {
	it("フィードが無いときは登録へ案内する", async () => {
		const response = await exports.default.fetch("http://localhost/");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-security-policy")).toContain("script-src 'self'");
		const body = await response.text();
		expect(body).toContain("フィードを登録する");
	});

	it("未読の記事を出し、既読にすると消える", async () => {
		await seedFeed([
			// 文字としての「<b>」（二重にエスケープしてある）。画面ではエスケープして出す
			{ guid: "a", title: "&amp;lt;b&amp;gt;A", date: NOW - HOUR },
			{ guid: "b", title: "B", date: NOW - 2 * HOUR },
		]);
		let body = await (await exports.default.fetch("http://localhost/")).text();
		expect(body).toContain("&lt;b&gt;A");
		expect(body).not.toContain("<b>A");
		const id = /data-id="(\d+)"/.exec(body)?.[1];

		const form = new FormData();
		form.set("read", "1");
		form.set("back", "/");
		const response = await exports.default.fetch(`http://localhost/items/${id}/read`, {
			method: "POST",
			body: form,
			headers: { origin: "http://localhost" },
			redirect: "manual",
		});
		expect(response.status).toBe(303);
		body = await (await exports.default.fetch("http://localhost/")).text();
		expect(body.match(/class="item[ "]/g)).toHaveLength(1);
		expect(body).toContain(">B<");
	});

	it("別のサイトからのフォーム送信は断る", async () => {
		const form = new FormData();
		form.set("ids", "1");
		const response = await exports.default.fetch("http://localhost/items/read", {
			method: "POST",
			body: form,
			headers: { origin: "https://evil.example" },
		});
		expect(response.status).toBe(403);
	});

	it("back は同じサイトのパスだけ", async () => {
		const form = new FormData();
		form.set("ids", "");
		form.set("back", "//evil.example/");
		const response = await exports.default.fetch("http://localhost/items/read", {
			method: "POST",
			body: form,
			headers: { origin: "http://localhost" },
			redirect: "manual",
		});
		expect(response.headers.get("location")).toBe("/");
	});

	it("サイトの URL からフィードを見つけて登録する", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url === "https://site.test/") {
				return new Response(`<link rel="alternate" type="application/rss+xml" href="/rss">`, {
					headers: { "content-type": "text/html" },
				});
			}
			if (url === "https://site.test/rss") {
				return new Response(rss([{ guid: "x", title: "X", date: Date.now() - HOUR }]), {
					headers: { "content-type": "application/rss+xml", etag: '"e"' },
				});
			}
			return new Response("not found", { status: 404 });
		});
		const form = new FormData();
		form.set("url", "https://site.test/");
		const response = await exports.default.fetch("http://localhost/feeds", {
			method: "POST",
			body: form,
			headers: { origin: "http://localhost" },
			redirect: "manual",
		});
		expect(response.headers.get("location")).toBe("/feeds?msg=added");
		const feeds = await env.DB.prepare("SELECT url, etag FROM feeds").all();
		expect(feeds.results).toEqual([{ url: "https://site.test/rss", etag: '"e"' }]);
	});
});

describe("定期実行", () => {
	it("新しい記事だけ足し、ETag を送り、次の時刻を決める", async () => {
		const id = await seedFeed();
		await env.DB.prepare("UPDATE feeds SET next_fetch_at = 0").run();
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(
				rss([
					{ guid: "a", title: "A", date: NOW - HOUR },
					{ guid: "new", title: "新しい", date: NOW - 60_000 },
					{ guid: "old", title: "古すぎる", date: NOW - RETENTION - HOUR },
				]),
				{ headers: { etag: '"v2"' } },
			),
		);
		const [result] = await poll(env.DB, NOW);
		expect(result).toMatchObject({ status: "ok", added: 1 });
		const headers = new Headers((fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined)?.headers);
		expect(headers.get("if-none-match")).toBe('"v1"');
		const feed = await getFeed(env.DB, id);
		expect(feed).toMatchObject({ etag: '"v2"', failures: 0, next_fetch_at: NOW + 30 * 60_000 });
		const { items } = await listItems(env.DB, { unreadOnly: true });
		expect(items.map((item) => item.title)).toEqual(["新しい", "A"]);
	});

	it("304 なら何も足さない", async () => {
		const id = await seedFeed();
		await env.DB.prepare("UPDATE feeds SET next_fetch_at = 0").run();
		vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304 }));
		const [result] = await poll(env.DB, NOW);
		expect(result?.status).toBe("not-modified");
		// 前回の ETag はそのまま、次の時刻だけ進む
		expect(await getFeed(env.DB, id)).toMatchObject({
			etag: '"v1"',
			next_fetch_at: NOW + 30 * 60_000,
		});
		expect((await listItems(env.DB, { unreadOnly: true })).items).toHaveLength(1);
	});

	it("失敗が続いたら間を延ばす", async () => {
		const id = await seedFeed();
		await env.DB.prepare("UPDATE feeds SET next_fetch_at = 0, failures = 2").run();
		vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("gone", { status: 410 }));
		await poll(env.DB, NOW);
		expect(await getFeed(env.DB, id)).toMatchObject({
			failures: 3,
			last_error: "HTTP 410",
			next_fetch_at: NOW + backoff(3),
		});
		expect(backoff(1)).toBe(30 * 60_000);
		expect(backoff(3)).toBe(2 * HOUR);
		expect(backoff(20)).toBe(24 * HOUR);
	});

	it("時刻が来ていないフィードは取りに行かない", async () => {
		await seedFeed();
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		expect(await poll(env.DB, NOW)).toEqual([]);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("既読で古い記事だけ消す", async () => {
		await seedFeed([
			{ guid: "read-old", title: "既読・古い", date: NOW - HOUR },
			{ guid: "unread-old", title: "未読・古い", date: NOW - HOUR },
		]);
		await env.DB.prepare(
			"UPDATE items SET published_at = ?, read_at = CASE WHEN guid = 'read-old' THEN 1 END",
		)
			.bind(NOW - RETENTION - HOUR)
			.run();
		expect(await cleanup(env.DB, NOW)).toBe(1);
		const { items } = await listItems(env.DB, { unreadOnly: false });
		expect(items.map((item) => item.title)).toEqual(["未読・古い"]);
	});
});
