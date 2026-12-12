/**
 * 画面の CSS と JS。Worker から配り、名前に中身のハッシュを入れて長くキャッシュさせる
 */
import css from "./app.css?raw";
import js from "./app.js?raw";

/** FNV-1a（名前を変えるためだけのハッシュ） */
function hash(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

export const assets = {
	css: { body: css, type: "text/css; charset=utf-8", version: hash(css) },
	js: { body: js, type: "text/javascript; charset=utf-8", version: hash(js) },
} as const;

export type AssetKind = keyof typeof assets;

export function assetPath(kind: AssetKind): string {
	return `/assets/app.${assets[kind].version}.${kind}`;
}
