/**
 * 画面（サーバーで HTML を作る）。html`` に埋め込んだ値はエスケープされる
 */
import { html } from "hono/html";
import type { FeedWithCounts, Item } from "../db.ts";
import { formatDate, hostname, isoDate } from "./format.ts";
import { assetPath } from "./assets.ts";

export type Theme = "light" | "dark" | null;

type Layout = {
	title: string;
	theme: Theme;
	unread: number;
	current: "items" | "feeds";
	message?: string;
	error?: string;
	body: unknown;
};

const GARDEN = "https://edit.infixer.link/";

export function layout(page: Layout) {
	return html`<!doctype html>
		<html lang="ja" data-theme="${page.theme ?? "system"}">
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="color-scheme" content="${page.theme ?? "light dark"}" />
				<meta name="robots" content="noindex, nofollow" />
				<title>${page.title}</title>
				<link rel="stylesheet" href="${assetPath("css")}" />
				<script type="module" src="${assetPath("js")}"></script>
			</head>
			<body>
				<a href="#main" class="skip-link">本文へスキップ</a>
				<header class="site-header">
					<a class="brand" href="/">RSS</a>
					<nav aria-label="メニュー">
						<a href="/" ${page.current === "items" ? html`aria-current="page"` : ""}
							>未読<span class="count">${page.unread}</span></a
						>
						<a href="/feeds" ${page.current === "feeds" ? html`aria-current="page"` : ""}
							>フィード</a
						>
						<a href="${GARDEN}">庭へ</a>
					</nav>
				</header>
				<main id="main" tabindex="-1">
					${page.message ? html`<p class="notice" role="status">${page.message}</p>` : ""}
					${page.error ? html`<p class="notice notice-error" role="alert">${page.error}</p>` : ""}
					${page.body}
				</main>
			</body>
		</html>`;
}

export type ItemsPage = {
	items: Item[];
	hasMore: boolean;
	unreadOnly: boolean;
	feed: { id: number; title: string } | null;
	feedCount: number;
	/** 今の URL（既読にしたあと戻る先） */
	back: string;
	now: number;
};

function query(params: Record<string, string | number | undefined | false>): string {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== false && value !== "") search.set(key, String(value));
	}
	const text = search.toString();
	return text ? `/?${text}` : "/";
}

function itemView(item: Item, page: ItemsPage) {
	const read = item.read_at !== null;
	return html`<article
		class="item${read ? " is-read" : ""}"
		data-id="${item.id}"
		tabindex="-1"
		aria-labelledby="item-${item.id}"
	>
		<p class="item-meta">
			<a href="${query({ feed: item.feed_id, all: !page.unreadOnly && 1 })}">${item.feed_title}</a>
			<time datetime="${isoDate(item.published_at)}"
				>${formatDate(item.published_at, page.now)}</time
			>
		</p>
		<a class="item-card" href="${item.url}" target="_blank" rel="noopener noreferrer" data-open>
			<span class="item-text">
				<span class="item-title" id="item-${item.id}">${item.title}</span>
				${item.summary ? html`<span class="item-summary">${item.summary}</span>` : ""}
				<span class="item-site">${hostname(item.url)}</span>
			</span>
			${item.image ? html`<img class="item-image" src="${item.image}" alt="" loading="lazy" decoding="async" />` : ""}
		</a>
		<form class="item-actions" method="post" action="/items/${item.id}/read" data-toggle-read>
			<input type="hidden" name="back" value="${page.back}" />
			<button
				type="submit"
				name="read"
				value="${read ? "0" : "1"}"
				aria-pressed="${read ? "true" : "false"}"
			>
				<span class="when-unread">既読にする</span><span class="when-read">未読に戻す</span>
			</button>
		</form>
	</article>`;
}

export function itemsPage(page: ItemsPage) {
	const heading = page.feed ? page.feed.title : page.unreadOnly ? "未読" : "すべての記事";
	const last = page.items.at(-1);
	const unreadIds = page.items.filter((item) => item.read_at === null).map((item) => item.id);
	const feedParam = page.feed?.id;
	return html`<div class="items-page">
		<div class="page-head">
			<h1>${heading}</h1>
			<p class="filters">
				<a href="${query({ feed: feedParam })}" ${page.unreadOnly ? html`aria-current="true"` : ""}
					>未読だけ</a
				>
				<a
					href="${query({ feed: feedParam, all: 1 })}"
					${page.unreadOnly ? "" : html`aria-current="true"`}
					>既読も</a
				>
				${page.feed ? html`<a href="${page.unreadOnly ? "/" : "/?all=1"}">すべてのフィード</a>` : ""}
			</p>
		</div>
		${
			page.items.length === 0
				? html`<p class="empty">
						${
							page.feedCount === 0
								? html`まだフィードがありません。<a href="/feeds">フィードを登録する</a>`
								: page.unreadOnly
									? "未読はありません。"
									: "記事はありません。"
						}
					</p>`
				: html`<div class="items">${page.items.map((item) => itemView(item, page))}</div>`
		}
		<div class="page-foot">
			${
				unreadIds.length > 0
					? html`<form method="post" action="/items/read">
							<input type="hidden" name="ids" value="${unreadIds.join(",")}" />
							<input
								type="hidden"
								name="back"
								value="${page.unreadOnly ? query({ feed: feedParam }) : page.back}"
							/>
							<button type="submit">ここまでの ${unreadIds.length} 件を既読にする</button>
						</form>`
					: ""
			}
			${
				page.hasMore && last
					? html`<a
							class="more"
							href="${query({ feed: feedParam, all: !page.unreadOnly && 1, before: `${last.published_at}.${last.id}` })}"
							>次の記事</a
						>`
					: ""
			}
		</div>
		<p class="keys" aria-hidden="true">
			<kbd>j</kbd> <kbd>k</kbd> 移動　<kbd>o</kbd> 開く　<kbd>m</kbd> 既読・未読
		</p>
	</div>`;
}

export function feedsPage(page: { feeds: FeedWithCounts[]; now: number; url?: string }) {
	return html`<div class="feeds-page">
		<h1>フィード</h1>
		<form class="add-feed" method="post" action="/feeds">
			<label for="feed-url">フィードかサイトの URL</label>
			<div class="add-feed-row">
				<input
					id="feed-url"
					name="url"
					type="url"
					required
					placeholder="https://example.com/"
					value="${page.url ?? ""}"
					autocomplete="off"
				/>
				<button type="submit">登録</button>
			</div>
			<p class="hint">サイトの URL なら、ページの中からフィードを探します。</p>
		</form>
		${
			page.feeds.length === 0
				? html`<p class="empty">まだフィードがありません。</p>`
				: html`<ul class="feeds">
						${page.feeds.map(
							(feed) =>
								html`<li class="feed">
									<div class="feed-main">
										<a class="feed-title" href="${query({ feed: feed.id, all: 1 })}"
											>${feed.title}</a
										>
										<span class="feed-url">${feed.url}</span>
										<span class="feed-stats"
											>未読 ${feed.unread} / ${feed.total} 件 ・
											${
												feed.fetched_at
													? html`${formatDate(feed.fetched_at, page.now)} に取得`
													: "まだ取得していません"
											}</span
										>
										${
											feed.failures > 0
												? html`<span class="feed-error"
														>失敗 ${feed.failures} 回：${feed.last_error}（次は
														${formatDate(feed.next_fetch_at, page.now)}）</span
													>`
												: ""
										}
									</div>
									<div class="feed-actions">
										<form method="post" action="/feeds/${feed.id}/refresh">
											<button type="submit">今すぐ取得</button>
										</form>
										<details class="danger">
											<summary>削除</summary>
											<form method="post" action="/feeds/${feed.id}/delete">
												<button type="submit" class="button-danger">
													「${feed.title}」と記事 ${feed.total} 件を削除
												</button>
											</form>
										</details>
									</div>
								</li>`,
						)}
					</ul>`
		}
	</div>`;
}
