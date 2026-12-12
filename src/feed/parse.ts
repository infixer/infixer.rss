/**
 * RSS 2.0・RSS 1.0（RDF）・Atom・JSON Feed を読む。
 * DOM のパーサーは Workers の CPU（無料プランは 10ms）には重いので、必要なところだけを正規表現で拾う。
 * 欲しいのは guid・link・title・日付・抜粋・画像だけ。
 */

export type ParsedItem = {
	guid: string;
	url: string;
	title: string;
	summary: string;
	image: string;
	/** unix ms。日付が無い・読めないときは null（呼ぶ側が見つけた時刻を入れる） */
	published: number | null;
};

export type ParsedFeed = {
	title: string;
	siteUrl: string;
	items: ParsedItem[];
};

/** 1 回に取り込む記事の数（新しいものから） */
export const MAX_ITEMS = 50;
/** 抜粋の長さ */
export const SUMMARY_CHARS = 300;

const NAMED: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	hellip: "…",
	mdash: "—",
	ndash: "–",
	rsquo: "’",
	lsquo: "‘",
	rdquo: "”",
	ldquo: "“",
	middot: "·",
	copy: "©",
};

export function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
		if (code[0] === "#") {
			const n =
				code[1] === "x" || code[1] === "X"
					? parseInt(code.slice(2), 16)
					: parseInt(code.slice(1), 10);
			return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
		}
		return NAMED[code.toLowerCase()] ?? whole;
	});
}

/** 要素の中身（CDATA を外し、文字参照を戻す。タグは残す） */
function inner(raw: string): string {
	const cdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, text: string) =>
		text.replace(/&/g, "&amp;"),
	);
	return decodeEntities(cdata).trim();
}

/** HTML を地の文にする（タグを落とし、空白を詰めて、長ければ切る） */
export function plainText(html: string, max = SUMMARY_CHARS): string {
	const text = decodeEntities(
		html
			.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
			.replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, " ")
			.replace(/<[^>]*>/g, ""),
	)
		.replace(/\s+/g, " ")
		.trim();
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** 最初に出てくる <name …>…</name> の中身（名前空間つきの名前もそのまま書く） */
function tag(xml: string, name: string): string | null {
	const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i");
	const m = re.exec(xml);
	return m ? inner(m[1]) : null;
}

/** 最初に出てくる <name …> の属性 */
function attr(
	xml: string,
	name: string,
	attribute: string,
	where?: (attrs: string) => boolean,
): string | null {
	const re = new RegExp(`<${name}(\\s[^>]*?)\\/?>`, "gi");
	for (const m of xml.matchAll(re)) {
		const attrs = m[1];
		if (where && !where(attrs)) continue;
		const value = new RegExp(`\\s${attribute}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attrs);
		if (value) return decodeEntities(value[2] ?? value[3] ?? "").trim();
	}
	return null;
}

function blocks(xml: string, name: string): string[] {
	const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "gi");
	return [...xml.matchAll(re)].map((m) => m[1]);
}

function parseDate(text: string | null | undefined): number | null {
	if (!text) return null;
	const time = Date.parse(text.trim());
	return Number.isFinite(time) ? time : null;
}

/** 相対 URL をフィードの場所から絶対 URL にする。http(s) 以外は捨てる */
export function absoluteUrl(value: string | null | undefined, base: string): string {
	if (!value) return "";
	try {
		const url = new URL(value.trim(), base);
		return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
	} catch {
		return "";
	}
}

/** 本文の中の最初の画像 */
function firstImage(html: string | null): string | null {
	if (!html) return null;
	return /<img\s[^>]*?src\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] ?? null;
}

const isImageType = (attrs: string) =>
	/type\s*=\s*["']image\//i.test(attrs) || !/type\s*=/i.test(attrs);

function rssItem(xml: string, base: string): ParsedItem {
	const url = absoluteUrl(tag(xml, "link") ?? attr(xml, "link", "href"), base);
	const description = tag(xml, "description");
	const content = tag(xml, "content:encoded");
	const image =
		attr(xml, "media:thumbnail", "url") ??
		attr(xml, "media:content", "url", isImageType) ??
		attr(xml, "enclosure", "url", (a) => /type\s*=\s*["']image\//i.test(a)) ??
		firstImage(description ?? content);
	return {
		guid: tag(xml, "guid") || url,
		url,
		title: plainText(tag(xml, "title") ?? "", 500),
		summary: plainText(description || content || ""),
		image: absoluteUrl(image, base),
		published: parseDate(tag(xml, "pubDate") ?? tag(xml, "dc:date") ?? tag(xml, "published")),
	};
}

function atomItem(xml: string, base: string): ParsedItem {
	const url = absoluteUrl(
		attr(xml, "link", "href", (a) => /rel\s*=\s*["']alternate["']/i.test(a)) ??
			attr(xml, "link", "href", (a) => !/rel\s*=/i.test(a)) ??
			attr(xml, "link", "href"),
		base,
	);
	const summary = tag(xml, "summary");
	const content = tag(xml, "content");
	const image =
		attr(xml, "media:thumbnail", "url") ??
		attr(xml, "media:content", "url", isImageType) ??
		firstImage(content ?? summary);
	return {
		guid: tag(xml, "id") || url,
		url,
		title: plainText(tag(xml, "title") ?? "", 500),
		summary: plainText(summary || content || ""),
		image: absoluteUrl(image, base),
		published: parseDate(tag(xml, "published") ?? tag(xml, "updated")),
	};
}

type JsonFeed = {
	title?: string;
	home_page_url?: string;
	items?: {
		id?: string | number;
		url?: string;
		external_url?: string;
		title?: string;
		summary?: string;
		content_text?: string;
		content_html?: string;
		image?: string;
		banner_image?: string;
		date_published?: string;
		date_modified?: string;
	}[];
};

function parseJson(text: string, base: string): ParsedFeed | null {
	let data: JsonFeed;
	try {
		data = JSON.parse(text) as JsonFeed;
	} catch {
		return null;
	}
	if (!Array.isArray(data.items)) return null;
	const items = data.items.map((item) => {
		const url = absoluteUrl(item.url ?? item.external_url, base);
		return {
			guid: String(item.id ?? url),
			url,
			title: plainText(item.title ?? "", 500),
			summary: plainText(item.summary || item.content_text || item.content_html || ""),
			image: absoluteUrl(
				item.image ?? item.banner_image ?? firstImage(item.content_html ?? null),
				base,
			),
			published: parseDate(item.date_published ?? item.date_modified),
		};
	});
	return {
		title: plainText(data.title ?? "", 200),
		siteUrl: absoluteUrl(data.home_page_url, base),
		items: tidy(items),
	};
}

/** URL も guid も無い記事は捨て、新しい順に MAX_ITEMS 件まで */
function tidy(items: ParsedItem[]): ParsedItem[] {
	return items
		.filter((item) => item.url && item.guid)
		.map((item) => ({ ...item, title: item.title || item.url }))
		.toSorted((a, b) => (b.published ?? 0) - (a.published ?? 0))
		.slice(0, MAX_ITEMS);
}

/**
 * フィードを読む。フィードでなければ null。
 * base はフィードの URL（相対 URL を絶対にするため）
 */
export function parseFeed(text: string, base: string): ParsedFeed | null {
	const head = text.trimStart().slice(0, 1);
	if (head === "{") return parseJson(text, base);

	if (/<feed[\s>]/i.test(text)) {
		const top = text.split(/<entry[\s>]/i)[0];
		return {
			title: plainText(tag(top, "title") ?? "", 200),
			siteUrl: absoluteUrl(
				attr(top, "link", "href", (a) => /rel\s*=\s*["']alternate["']/i.test(a)) ??
					attr(top, "link", "href", (a) => !/rel\s*=/i.test(a)),
				base,
			),
			items: tidy(blocks(text, "entry").map((xml) => atomItem(xml, base))),
		};
	}

	if (/<(rss|rdf:RDF)[\s>]/i.test(text)) {
		const channel = tag(text, "channel") ?? text;
		const top = channel.split(/<item[\s>]/i)[0];
		return {
			title: plainText(tag(top, "title") ?? "", 200),
			siteUrl: absoluteUrl(tag(top, "link"), base),
			items: tidy(blocks(text, "item").map((xml) => rssItem(xml, base))),
		};
	}
	return null;
}

/**
 * HTML のページからフィードの場所を探す（<link rel="alternate" type="application/rss+xml" …>）。
 * サイトの URL を入れたときに使う
 */
export function discoverFeeds(html: string, base: string): string[] {
	const out: string[] = [];
	for (const m of html.matchAll(/<link\s[^>]*>/gi)) {
		const el = m[0];
		if (!/rel\s*=\s*["']?alternate/i.test(el)) continue;
		if (!/type\s*=\s*["']?application\/(rss\+xml|atom\+xml|feed\+json|json)/i.test(el)) continue;
		const href = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(el);
		const url = absoluteUrl(decodeEntities(href?.[2] ?? href?.[3] ?? href?.[4] ?? ""), base);
		if (url && !out.includes(url)) out.push(url);
	}
	return out;
}
