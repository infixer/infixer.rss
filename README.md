# infixer.rss

自分用の RSS リーダー。`rss.infixer.link`（Cloudflare Access の内側）で動かす。
庭（[infixer/infixer.link](https://github.com/infixer/infixer.link)）とは別の Worker・別の D1 にしてある。
理由は庭の [docs/rss-reader.md](https://github.com/infixer/infixer.link/blob/main/docs/rss-reader.md)（記事は読んだら要らない・機械が定期的に書く、と庭とは性質が違うため）。

## できること

- フィードの登録（フィードの URL か、サイトの URL。サイトなら `<link rel="alternate">` からフィードを探す）と削除
- RSS 2.0・RSS 1.0（RDF）・Atom・JSON Feed を読む
- 15 分おきの定期実行（Cron）で、取りに行く時刻が来たフィードを 5 件ずつ取りに行く
  - 成功したら 30 分後にまた。失敗が続いたら間を延ばす（30 分 → 1 時間 → 2 時間 → … → 1 日）
  - `If-None-Match` / `If-Modified-Since` を付けて、変わっていなければ 304 で済ませる
  - 本文は 512KB までしか読まない。1 回に取り込む記事は新しいものから 50 件
- 未読の一覧（新しい順・フィードごと）。リンクを開くと既読。「ここまでの n 件を既読にする」でまとめて既読
- キーボード：`j` / `k` で移動、`o` で開く、`m` で既読・未読
- 掃除：既読で 30 日より古い記事は消す。30 日より古い記事は取り込まない（消したものが戻ってこないように）
- テーマは庭で選んだもの（cookie `theme`、Domain=infixer.link）に従う。選んでいなければ端末の設定

まだ無いもの：庭への「拾う」（記事の公開日の日付ページにリンクカードを入れる）、OPML の読み込み・書き出し。

## 作り

| ところ         | もの                                                                 |
| -------------- | -------------------------------------------------------------------- |
| Worker         | Hono。画面はサーバーで作る HTML（`src/ui/views.ts`）＋小さな JS      |
| 定期実行       | `scheduled()`（`src/poll.ts`）。`cloudflare.config.ts` の `triggers` |
| データ         | D1 `infixer-rss`（`feeds`・`items`。`migrations/`）                  |
| フィードを読む | 正規表現ベースの軽いパーサー（`src/feed/parse.ts`）。DOM は使わない  |
| 認証           | Cloudflare Access ＋ Worker でも JWT を検証（`src/access.ts`）       |

- 外のサイトへは `User-Agent: Mozilla/5.0 (compatible; infixer-rss/1.0; +https://infixer.link)` で行く
- 画面は `Content-Security-Policy` で自分の JS・CSS だけ。記事の画像は https ならどこからでも。
  `Referrer-Policy: no-referrer` で、記事を開いても画像を読んでもこのサイトの URL は相手に渡らない
- フォームの送信は同じサイトからだけ（`hono/csrf`）

## 手元で動かす

```sh
pnpm install
pnpm db:migrate    # 手元の D1 に表を作る
pnpm dev           # http://localhost:5173/（localhost では Access を確かめない）
pnpm test          # テスト（Workers のランタイムで動く）
pnpm check         # 整形・lint・型
```

定期実行を手元で試すには、開発サーバーが出す
`POST /cdn-cgi/local/explorer/api/local/scheduled?worker=infixer-rss`（本文 `{"cron":"*/15 * * * *"}`）を呼ぶ。

## 本番に出す（まだ出していない）

1. D1 を作る：`pnpm cf d1 create`（名前 `infixer-rss`）。出てきた ID を `cloudflare.config.ts` の `PRODUCTION_D1_ID` に書く
2. 表を作る：`pnpm cf d1 migrations apply <ID>`
3. Cloudflare Access のアプリを `rss.infixer.link` に作り、庭と同じ再利用ポリシー（自分だけ）を付ける。
   アプリの AUD を `cloudflare.config.ts` の `ACCESS_AUD` に書く（空のままだと常に 403）
4. `pnpm build && pnpm deploy`（独自ドメイン `rss.infixer.link` と Cron も一緒に設定される）
