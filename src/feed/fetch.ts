/**
 * フィードを取りに行く。前回の ETag・Last-Modified を付けて、変わっていなければ 304 で済ませる。
 * 本文は MAX_BYTES までしか読まない（巨大なフィードで CPU とメモリを使い切らないように）
 */
import { discoverFeeds, parseFeed, type ParsedFeed } from "./parse.ts";

export const USER_AGENT = "Mozilla/5.0 (compatible; infixer-rss/1.0; +https://infixer.link)";
export const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 10_000;

export type FetchResult =
	| { kind: "not-modified" }
	| { kind: "ok"; feed: ParsedFeed; etag: string | null; lastModified: string | null; url: string }
	| { kind: "error"; message: string };

/** 本文を MAX_BYTES まで読む（超えた分は捨てる。XML の途中で切れても、読めた記事だけ使う） */
async function readLimited(response: Response): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) return "";
	const chunks: Uint8Array[] = [];
	let size = 0;
	while (size < MAX_BYTES) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		size += value.byteLength;
	}
	void reader.cancel().catch(() => {});
	const bytes = new Uint8Array(Math.min(size, MAX_BYTES));
	let offset = 0;
	for (const chunk of chunks) {
		const part = chunk.subarray(0, bytes.length - offset);
		bytes.set(part, offset);
		offset += part.length;
		if (offset >= bytes.length) break;
	}
	return new TextDecoder(charset(response.headers.get("content-type")), {
		fatal: false,
		ignoreBOM: false,
	}).decode(bytes);
}

function charset(contentType: string | null): string {
	const name = /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1]?.toLowerCase();
	// TextDecoder が知らない名前なら UTF-8 で読む
	try {
		return name ? new TextDecoder(name).encoding : "utf-8";
	} catch {
		return "utf-8";
	}
}

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
	return fetch(url, {
		headers: {
			"user-agent": USER_AGENT,
			accept:
				"application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.5, */*;q=0.1",
			...headers,
		},
		redirect: "follow",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
}

export async function fetchFeed(
	url: string,
	cache: { etag?: string | null; lastModified?: string | null } = {},
): Promise<FetchResult> {
	const headers: Record<string, string> = {};
	if (cache.etag) headers["if-none-match"] = cache.etag;
	if (cache.lastModified) headers["if-modified-since"] = cache.lastModified;
	let response: Response;
	try {
		response = await get(url, headers);
	} catch (error) {
		return { kind: "error", message: (error as Error).message || "fetch failed" };
	}
	if (response.status === 304) {
		void response.body?.cancel();
		return { kind: "not-modified" };
	}
	if (!response.ok) {
		void response.body?.cancel();
		return { kind: "error", message: `HTTP ${response.status}` };
	}
	const text = await readLimited(response);
	const feed = parseFeed(text, response.url || url);
	if (!feed) return { kind: "error", message: "フィードとして読めませんでした" };
	return {
		kind: "ok",
		feed,
		etag: response.headers.get("etag"),
		lastModified: response.headers.get("last-modified"),
		url: response.url || url,
	};
}

/**
 * 登録するときに使う。フィードの URL ならそのまま、サイトの URL ならページの中からフィードを探す
 */
export async function resolveFeed(
	input: string,
): Promise<
	| { url: string; feed: ParsedFeed; etag: string | null; lastModified: string | null }
	| { error: string }
> {
	const first = await fetchFeed(input);
	if (first.kind === "ok") return first;
	if (first.kind === "not-modified") return { error: "取得できませんでした" };

	// フィードでなければ HTML としてもう一度読み、<link rel="alternate"> を探す
	let html: string;
	let base = input;
	try {
		const response = await get(input);
		if (!response.ok) return { error: first.message };
		base = response.url || input;
		html = await readLimited(response);
	} catch (error) {
		return { error: (error as Error).message || first.message };
	}
	for (const candidate of discoverFeeds(html, base).slice(0, 3)) {
		const result = await fetchFeed(candidate);
		if (result.kind === "ok") return result;
	}
	return { error: "このページからフィードが見つかりませんでした" };
}
