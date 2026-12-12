import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * ローカル開発用の D1 の ID（本物ではない。.cloudflare/state 内のファイルを決めるだけ）。
 * cf の D1 コマンドは名前ではなく ID を要求するので、固定値にしておく。
 */
export const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000002";

/** 本番の D1（infixer-rss）の ID */
export const PRODUCTION_D1_ID = "5f14d407-60e4-4876-b9df-b2fb83bdf6ad";

/**
 * RSS リーダー。rss.infixer.link（Cloudflare Access の内側）で、自分だけが使う。
 * 15 分おきに、取りに行く時刻が来たフィードを少しずつ取りに行く（src/poll.ts）。
 */
export default defineConfig(({ mode }) => ({
	worker: {
		name: "infixer-rss",
		compatibilityDate: "2026-12-12",
		entrypoint,
		env: {
			DB: bindings.d1({
				name: "infixer-rss",
				id: mode === "development" ? LOCAL_D1_ID : PRODUCTION_D1_ID,
			}),
			// Cloudflare Access（アプリ「infixer.rss」）。Worker 側でも JWT を検証する。
			// 空にすると常に 403（fail closed）。手元の開発サーバーだけは検証しない
			ACCESS_TEAM_DOMAIN: bindings.text("hidden-wildflower-3b2f.cloudflareaccess.com"),
			ACCESS_AUD: bindings.text("97da0c8fbc7b5925a935187e18117f90d60f06b8a767bc38cf50393fa7104b2c"),
		},
		triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
		domains: ["rss.infixer.link"],
		// 独自ドメインだけで公開する（*.workers.dev やプレビュー URL からは見せない）
		workersDev: false,
		previewUrls: false,
	},
}));
