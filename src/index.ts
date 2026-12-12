/**
 * RSS リーダーの Worker。画面（fetch）と、15 分おきの取得（scheduled）
 */
import { Hono, type Context } from "hono";
import { csrf } from "hono/csrf";
import { getCookie } from "hono/cookie";
import { isLocalDev, verifyAccess } from "./access.ts";
import {
	addFeed,
	deleteFeed,
	findFeedByUrl,
	getFeed,
	listFeeds,
	listItems,
	markRead,
	setRead,
	unreadCount,
} from "./db.ts";
import { resolveFeed } from "./feed/fetch.ts";
import { absoluteUrl } from "./feed/parse.ts";
import { poll, pollFeed } from "./poll.ts";
import { assets, type AssetKind } from "./ui/assets.ts";
import { feedsPage, itemsPage, layout, type Theme } from "./ui/views.ts";

type App = { Bindings: Env };

const app = new Hono<App>();

const CSP = [
	"default-src 'none'",
	"script-src 'self'",
	"style-src 'self'",
	// 記事の画像はどこからでも
	"img-src https: data:",
	"connect-src 'self'",
	"form-action 'self'",
	"base-uri 'none'",
	"frame-ancestors 'none'",
].join("; ");

// Access の JWT を確かめる（手元の開発サーバーだけは通す）
app.use(async (c, next) => {
	const url = new URL(c.req.url);
	const ok =
		isLocalDev(url) ||
		(await verifyAccess(c.req.raw, {
			teamDomain: c.env.ACCESS_TEAM_DOMAIN,
			aud: c.env.ACCESS_AUD,
		}));
	if (!ok) return c.text("Forbidden", 403);
	await next();
	c.header("content-security-policy", CSP);
	c.header("referrer-policy", "no-referrer");
	c.header("x-content-type-options", "nosniff");
	if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
});

// 別のサイトからのフォーム送信を断る
app.use(csrf());

/** 庭（infixer.link）で選んだテーマ。cookie は Domain=infixer.link なので、ここにも届く */
function theme(c: Context<App>): Theme {
	const value = getCookie(c, "theme");
	return value === "light" || value === "dark" ? value : null;
}

/** フォームの文字の値（ファイルなどは空にする） */
function field(form: Record<string, unknown>, name: string): string {
	const value = form[name];
	return typeof value === "string" ? value : "";
}

/** フォームの back（戻る先）。同じサイトのパスだけ */
function backPath(value: unknown, fallback = "/"): string {
	return typeof value === "string" &&
		value.startsWith("/") &&
		!value.startsWith("//") &&
		!value.includes("\\")
		? value
		: fallback;
}

/** JS から呼ばれたとき（fetch）は 204、フォームなら 303 で戻る */
function done(c: Context<App>, back: string) {
	if (c.req.header("x-requested-with") === "fetch") return c.body(null, 204);
	return c.redirect(back, 303);
}

const MESSAGES: Record<string, string> = {
	added: "フィードを登録しました。",
	deleted: "フィードを削除しました。",
	refreshed: "取得しました。",
	exists: "そのフィードはもう登録してあります。",
	read: "既読にしました。",
};

function message(c: Context<App>): string | undefined {
	return MESSAGES[c.req.query("msg") ?? ""];
}

function parseId(value: string | undefined): number | null {
	const n = Number(value);
	return Number.isSafeInteger(n) && n > 0 ? n : null;
}

app.get("/assets/:name", (c) => {
	const m = /^app\.([a-z0-9]+)\.(css|js)$/.exec(c.req.param("name"));
	const asset = m ? assets[m[2] as AssetKind] : undefined;
	if (!m || !asset) return c.notFound();
	return c.body(asset.body, 200, {
		"content-type": asset.type,
		// 名前に中身のハッシュが入っているので、古い名前で来たら短く
		"cache-control": m[1] === asset.version ? "private, max-age=31536000, immutable" : "no-store",
	});
});

app.get("/", async (c) => {
	const db = c.env.DB;
	const now = Date.now();
	const feedId = parseId(c.req.query("feed")) ?? undefined;
	const unreadOnly = c.req.query("all") !== "1";
	const before = /^(\d+)\.(\d+)$/.exec(c.req.query("before") ?? "");
	const [feed, list, unread, feeds] = await Promise.all([
		feedId ? getFeed(db, feedId) : null,
		listItems(db, {
			feedId,
			unreadOnly,
			before: before ? { published: Number(before[1]), id: Number(before[2]) } : undefined,
		}),
		unreadCount(db),
		db.prepare("SELECT count(*) AS n FROM feeds").first<{ n: number }>(),
	]);
	const url = new URL(c.req.url);
	return c.html(
		layout({
			title: feed ? `${feed.title} - RSS` : unread > 0 ? `未読 ${unread} - RSS` : "RSS",
			theme: theme(c),
			unread,
			current: "items",
			message: message(c),
			body: itemsPage({
				...list,
				unreadOnly,
				feed: feed ? { id: feed.id, title: feed.title } : null,
				feedCount: feeds?.n ?? 0,
				back: url.pathname + url.search.replace(/[?&]msg=[^&]*/, ""),
				now,
			}),
		}),
	);
});

app.post("/items/read", async (c) => {
	const form = await c.req.parseBody();
	const ids = field(form, "ids")
		.split(",")
		.map((id) => parseId(id))
		.filter((id): id is number => id !== null)
		.slice(0, 500);
	await markRead(c.env.DB, ids, Date.now());
	return done(c, backPath(form.back));
});

app.post("/items/:id/read", async (c) => {
	const id = parseId(c.req.param("id"));
	if (!id) return c.notFound();
	const form = await c.req.parseBody();
	const found = await setRead(c.env.DB, id, form.read !== "0", Date.now());
	if (!found) return c.notFound();
	return done(c, backPath(form.back));
});

async function renderFeeds(
	c: Context<App>,
	extra: { error?: string; url?: string } = {},
	status: 200 | 422 = 200,
) {
	const db = c.env.DB;
	const [feeds, unread] = await Promise.all([listFeeds(db), unreadCount(db)]);
	return c.html(
		layout({
			title: "フィード - RSS",
			theme: theme(c),
			unread,
			current: "feeds",
			message: message(c),
			error: extra.error,
			body: feedsPage({ feeds, now: Date.now(), url: extra.url }),
		}),
		status,
	);
}

app.get("/feeds", (c) => renderFeeds(c));

app.post("/feeds", async (c) => {
	const form = await c.req.parseBody();
	const input = field(form, "url").trim();
	const url = absoluteUrl(input, "https://invalid.invalid/");
	if (!url || !/^https?:\/\/[^/]/i.test(input)) {
		return renderFeeds(
			c,
			{ error: "http:// か https:// で始まる URL を入れてください。", url: input },
			422,
		);
	}
	const db = c.env.DB;
	if (await findFeedByUrl(db, url)) return c.redirect("/feeds?msg=exists", 303);
	const resolved = await resolveFeed(url);
	if ("error" in resolved)
		return renderFeeds(c, { error: `登録できませんでした：${resolved.error}`, url: input }, 422);
	if (await findFeedByUrl(db, resolved.url)) return c.redirect("/feeds?msg=exists", 303);
	await addFeed(db, resolved, Date.now());
	return c.redirect("/feeds?msg=added", 303);
});

app.post("/feeds/:id/refresh", async (c) => {
	const id = parseId(c.req.param("id"));
	const feed = id ? await getFeed(c.env.DB, id) : null;
	if (!feed) return c.notFound();
	// 前回の ETag を付けずに取りに行く（直してもらったフィードをすぐ確かめたいとき用）
	await pollFeed(c.env.DB, { ...feed, etag: null, last_modified: null }, Date.now());
	return c.redirect("/feeds?msg=refreshed", 303);
});

app.post("/feeds/:id/delete", async (c) => {
	const id = parseId(c.req.param("id"));
	if (!id) return c.notFound();
	await deleteFeed(c.env.DB, id);
	return c.redirect("/feeds?msg=deleted", 303);
});

export default {
	fetch: app.fetch,
	async scheduled(controller, env, ctx) {
		ctx.waitUntil(poll(env.DB, controller.scheduledTime).then(() => undefined));
	},
} satisfies ExportedHandler<Env>;
