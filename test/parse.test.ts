import { describe, expect, it } from "vite-plus/test";
import { decodeEntities, discoverFeeds, parseFeed, plainText } from "../src/feed/parse.ts";

const BASE = "https://example.com/feed.xml";

describe("parseFeed", () => {
	it("RSS 2.0", () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/">
<channel>
	<title>例のブログ &amp; メモ</title>
	<link>https://example.com/</link>
	<item>
		<title><![CDATA[一つ目 <b>太字</b>]]></title>
		<link>https://example.com/posts/1</link>
		<guid isPermaLink="false">post-1</guid>
		<pubDate>Wed, 09 Dec 2026 09:30:00 +0900</pubDate>
		<description><![CDATA[<p>本文の<a href="#">抜粋</a>です。</p><img src="/img/1.png">]]></description>
	</item>
	<item>
		<title>二つ目</title>
		<link>/posts/2</link>
		<pubDate>Thu, 10 Dec 2026 09:30:00 +0900</pubDate>
		<media:thumbnail url="https://cdn.example.com/2.jpg" />
		<content:encoded><![CDATA[<p>全文</p>]]></content:encoded>
	</item>
</channel>
</rss>`;
		const feed = parseFeed(xml, BASE);
		expect(feed?.title).toBe("例のブログ & メモ");
		expect(feed?.siteUrl).toBe("https://example.com/");
		expect(feed?.items).toEqual([
			{
				guid: "https://example.com/posts/2",
				url: "https://example.com/posts/2",
				title: "二つ目",
				summary: "全文",
				image: "https://cdn.example.com/2.jpg",
				published: Date.parse("2026-12-10T00:30:00Z"),
			},
			{
				guid: "post-1",
				url: "https://example.com/posts/1",
				title: "一つ目 太字",
				summary: "本文の抜粋です。",
				image: "https://example.com/img/1.png",
				published: Date.parse("2026-12-09T00:30:00Z"),
			},
		]);
	});

	it("Atom", () => {
		const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
	<title type="text">Atom の例</title>
	<link href="https://example.org/feed" rel="self"/>
	<link href="https://example.org/"/>
	<entry>
		<title>記事</title>
		<link rel="alternate" type="text/html" href="https://example.org/a"/>
		<link rel="enclosure" href="https://example.org/a.mp3"/>
		<id>tag:example.org,2026:a</id>
		<updated>2026-12-11T12:00:00Z</updated>
		<summary type="html">&lt;p&gt;HTML の&lt;em&gt;要約&lt;/em&gt;&lt;/p&gt;</summary>
	</entry>
</feed>`;
		const feed = parseFeed(xml, "https://example.org/feed");
		expect(feed?.title).toBe("Atom の例");
		expect(feed?.siteUrl).toBe("https://example.org/");
		expect(feed?.items[0]).toEqual({
			guid: "tag:example.org,2026:a",
			url: "https://example.org/a",
			title: "記事",
			summary: "HTML の要約",
			image: "",
			published: Date.parse("2026-12-11T12:00:00Z"),
		});
	});

	it("RSS 1.0（RDF）", () => {
		const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel rdf:about="https://example.jp/"><title>RDF</title><link>https://example.jp/</link></channel>
<item rdf:about="https://example.jp/1"><title>はてな風</title><link>https://example.jp/1</link><dc:date>2026-12-01T10:00:00+09:00</dc:date></item>
</rdf:RDF>`;
		const feed = parseFeed(xml, "https://example.jp/rss");
		expect(feed?.title).toBe("RDF");
		expect(feed?.items[0]?.url).toBe("https://example.jp/1");
		expect(feed?.items[0]?.published).toBe(Date.parse("2026-12-01T01:00:00Z"));
	});

	it("JSON Feed", () => {
		const json = JSON.stringify({
			version: "https://jsonfeed.org/version/1.1",
			title: "JSON",
			home_page_url: "https://example.net/",
			items: [
				{
					id: "1",
					url: "https://example.net/1",
					title: "一",
					content_html: "<p>中身</p>",
					date_published: "2026-12-05T00:00:00Z",
				},
			],
		});
		const feed = parseFeed(json, "https://example.net/feed.json");
		expect(feed?.items).toEqual([
			{
				guid: "1",
				url: "https://example.net/1",
				title: "一",
				summary: "中身",
				image: "",
				published: Date.parse("2026-12-05T00:00:00Z"),
			},
		]);
	});

	it("日付が無い・タイトルが無い・URL が無い記事", () => {
		const xml = `<rss><channel><title>t</title>
			<item><link>https://example.com/x</link></item>
			<item><title>URL なし</title></item>
		</channel></rss>`;
		const items = parseFeed(xml, BASE)?.items;
		expect(items).toHaveLength(1);
		expect(items?.[0]).toMatchObject({ title: "https://example.com/x", published: null });
	});

	it("javascript: の URL は捨てる", () => {
		const xml = `<rss><channel><item><title>x</title><link>javascript:alert(1)</link><guid>g</guid></item></channel></rss>`;
		expect(parseFeed(xml, BASE)?.items).toEqual([]);
	});

	it("フィードでないものは null", () => {
		expect(parseFeed("<!doctype html><html><body>hi</body></html>", BASE)).toBeNull();
		expect(parseFeed("{not json", BASE)).toBeNull();
	});
});

describe("文字", () => {
	it("文字参照を戻す", () => {
		expect(decodeEntities("&lt;a&gt; &#12354; &#x3044; &hellip; &unknown;")).toBe(
			"<a> あ い … &unknown;",
		);
	});

	it("HTML を地の文にして切る", () => {
		expect(plainText("<p>a</p><p>b<script>x</script></p>")).toBe("a b");
		expect(plainText("あ".repeat(10), 5)).toBe("ああああ…");
	});
});

describe("discoverFeeds", () => {
	it("<link rel=alternate> からフィードを探す", () => {
		const html = `<html><head>
			<link rel="stylesheet" href="/a.css">
			<link rel="alternate" type="application/rss+xml" title="RSS" href="/feed">
			<link rel="alternate" type="application/atom+xml" href="https://example.com/atom.xml">
			<link rel="alternate" hreflang="en" href="/en/">
		</head></html>`;
		expect(discoverFeeds(html, "https://example.com/blog/")).toEqual([
			"https://example.com/feed",
			"https://example.com/atom.xml",
		]);
	});
});
