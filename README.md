# Kaito Music (`na8526130-cell/g`)

YouTube 音源のストリーミング再生、同期歌詞、イコライザー／DJ ミキサー、同時試聴ルーム、共有オフラインライブラリ、各種メディア／ゲーム／マンガ統合ハブ（Tools Hub）を備えたフルスタック PWA 音楽アプリケーションです。

- **リポジトリ**: https://github.com/na8526130-cell/g
- **公開デモ**: https://g-kaito11.vercel.app
- **アプリ表記**: `Kaito Music` / `kaito-music`（`metadata.json` / `render.yaml` では `zero-music`）

> ※ リポジトリ内の一部アセット・管理設定や `YOUTUBE_COOKIE` 等の環境変数は、運用環境に合わせて適切に管理してください。

---

## 主な機能

### 音楽再生・プレイヤー
- **ストリーミング & フォールバック再生**: `youtubei.js` によるダイレクト音声ストリーミングと YouTube 埋め込みプレイヤーの自動フォールバック再生
- **HLS 対応**: `hls.js` によるストリーミング再生
- **多彩な表示モード**: プレイヤーバー、ミニフローティングプレイヤー、フルスクリーンプレイヤー、カーモード、コンパクトコンパニオンモード、デバイス別モード切替（PC / モバイル）
- **ギャップレス再生・キュー管理**: 再生キューの編集、関連曲取得、トラックごとのオフセット調整

### 音響処理・DJ
- **Audio DSP / イコライザー**: Web Audio ベースの音質調整エンジン（`AudioDspModal`）
- **DJ ミキサー**: ブラウザ上で操作できるミキサーモーダル（`DjMixerModal`）

### 歌詞・発見・AI 連携
- **同期歌詞 & 翻訳ガイド**: 歌詞ドロワー表示、歌詞検索、Gemini API（`@google/genai`）を使った翻訳ガイド生成
- **AI プレイリスト生成**: プロンプト・ムードをもとにしたプレイリスト企画生成（未設定時はフォールバック動作）
- **探索・キュレーション**: Explore、Oricon、Spotify キュレーション＆プレイリストインポート、ムード／BPM レコメンド、クラシック探索、アーティスト詳細・セットリスト、ポッドキャスト検索・再生

### ソーシャル・同時試聴・遊び機能
- **Listening Party（同時試聴ルーム）**: WebSocket（`ws`）およびポーリング併用によるリアルタイム同期再生
- **弾幕・コメント**: 画面上に流れる弾幕コメント（`DanmakuOverlay`）、楽曲コメント・いいね・感情分析
- **アカウント & ソーシャル**: 登録／ログイン、同期、フォロー／ブロック／通報、通知ドロワー、コラボプレイリスト、Blend 作成、デバイス間 Connect 操作
- **シェア・エンタメ**: ストーリーカード生成、イントロクイズ、Music Match、Listening Wrapped

### オフライン・ダウンロード・管理
- **PWA 対応**: `vite-plugin-pwa` / Workbox によるインストール・キャッシュ戦略（アートワーク・共有オフライン音源のキャッシュ等）
- **共有オフラインライブラリ**: 音源のアップロード（分割フロー）、カバー画像登録、再生数カウント、削除・復旧（Vercel 環境では Blob 連携対応）
- **メディアダウンロード／変換（Freemake モーダル）**: フォーマット取得、ジョブ管理（SSE イベント）、アートワーク埋め込み（`ffmpeg-static` / Cobalt API 対応）
- **管理コンソール**: ユーザー管理、パスワードリセット、BAN・NG ワード・通報対応、お知らせ配信、トースト送信、キャッシュ削除、統計・エラーログ確認、InnerTube インスペクター、バックアップ JSON 入出力

### Tools Hub（統合アプリ）
`src/data/toolsCatalog.ts` で管理されているネイティブ／iframe 統合ツール群です。

| カテゴリ | 収録ツール | 形式 |
| :--- | :--- | :--- |
| **音楽・動画** | SoundCloak（SoundCloud 検索・再生・DL） | Native |
| **音楽・動画** | ニコニコ動画・生放送（弾幕コメント付き HLS 再生） | Native |
| **音楽・動画** | Choco-Abema（ABEMA TV ビューア） | iframe |
| **ゲーム** | CloudMoon Web / CloudMoon.io | iframe |
| **ゲーム** | Gartic Phone（マルチミラー対応） | iframe |
| **ゲーム** | 監禁 / メンヘラちゃん家からの脱出 / きのこぬん / かわいいは壊せる / aaaa (RMMZ) | iframe |
| **マンガ** | MangaRW v2 / Momon-ga（ミラー切替対応） | iframe |

---

## 技術スタック

- **フロントエンド**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Motion, Lucide React, `hls.js`, `vite-plugin-pwa`
- **バックエンド**: Node.js (`>= 22.12.0`), Express 4, `ws`（WebSocket）, `tsx`
- **メディア / 外部連携**: `youtubei.js`, `ffmpeg-static`, `@google/genai`
- **デプロイ対応**: Node.js / Render, Vercel Serverless Functions, Google Apps Script（GAS）

---

## ディレクトリ構成

```text
.
├── api/
│   └── index.ts                 # Vercel Serverless エントリポイント
├── data/                        # ローカル保存データ（app_storage.json / 共有オフライン音源など）
├── gas/                         # Google Apps Script 向けビルド出力（分割 HTML / .gs）
├── public/                      # PWA アイコン・ファビコン・静的アセット
├── scripts/
│   ├── build-gas.ts             # GAS 用バンドル・チャンク分割スクリプト
│   └── generate-pwa-icons.ts    # PWA アイコン生成スクリプト
├── src/
│   ├── components/              # プレイヤー・モーダル・管理コンソール・Tools UI など
│   ├── context/                 # PlayerContext（状態管理）
│   ├── data/                    # toolsCatalog.ts（Tools Hub 定義）
│   ├── hooks/                   # オンライン状態・PWA インストールフック
│   ├── server/                  # Express API モジュール群（audio, ai, freemake, sharedOffline, tools 等）
│   ├── services/                # API クライアント・DSP エンジン・オフライン保存・WebSocket
│   ├── types/                   # TypeScript 型定義
│   ├── utils/                   # GAS ブリッジ・HLS 接続・検索変換・バックアップ等
│   ├── views/                   # Home / Search / Library / Artist / Album / Party / Podcasts / ToolsHub
│   ├── App.tsx
│   └── main.tsx
├── server.ts                    # Express + WebSocket サーバー本体
├── render.yaml                  # Render デプロイ設定
├── vercel.json                  # Vercel デプロイ設定
├── vite.config.ts               # Vite + PWA（Workbox）設定
└── package.json
```

---

## セットアップ & ローカル実行

### 必要環境
- Node.js `>= 22.12.0`
- npm（または互換パッケージマネージャー。リポジトリに `bun.lock` も含まれています）

### 手順

```bash
# 1. クローン
git clone https://github.com/na8526130-cell/g.git
cd g

# 2. 依存関係のインストール
npm install

# 3. 環境変数の設定
cp .env.example .env
# 必要に応じて .env を編集

# 4. 開発サーバー起動（http://localhost:3000）
npm run dev
```

### 主な npm スクリプト

| コマンド | 内容 |
| :--- | :--- |
| `npm run dev` | `tsx server.ts` で開発サーバーを起動 |
| `npm run build` | `vite build` でフロントエンドをビルド |
| `npm start` | 本番モードで `server.ts` を起動 |
| `npm run preview` | ビルド成果物をプレビュー |
| `npm run build:gas` | Vite ビルド後に Google Apps Script 用ファイルを `gas/` へ生成 |
| `npm run lint` | `tsc --noEmit` による型チェック |
| `npm run clean` | `dist` / `server.js` の削除 |

---

## 環境変数

`.env.example` およびサーバーコードで参照される主な環境変数です（必要なものだけ設定してください）。

| 変数名 | 用途 |
| :--- | :--- |
| `PORT` | サーバー待受ポート（デフォルト: 3000 系環境変数準拠） |
| `NODE_ENV` | 実行モード（`production` など） |
| `GEMINI_API_KEY` | AI プレイリスト生成・歌詞翻訳ガイド・コメント感情分析用 |
| `ADMIN_PASSWORD` | 管理コンソールログイン用パスワード |
| `ADMIN_PASSWORD_HASH` | 管理コンソール用パスワードハッシュ |
| `ADMIN_SESSION_SECRET` | 管理セッション署名用シークレット |
| `DATA_DIR` | 永続データの保存先ディレクトリ |
| `CACHE_DIR` | KV キャッシュの保存先ディレクトリ |
| `YOUTUBE_COOKIE` | YouTube 音源取得・ダウンロード時の Cookie（任意） |
| `YOUTUBE_PO_TOKEN` | YouTube 音源取得・ダウンロード時の PO Token（任意） |
| `COBALT_API_URL` | メディア取得用 Cobalt API の URL（任意） |
| `FFMPEG_PATH` / `FFPROBE_PATH` | 任意の `ffmpeg` / `ffprobe` 実行ファイルパス |
| `BLOB_READ_WRITE_TOKEN` | Vercel 環境での共有オフラインストレージ用トークン（任意） |

---

## 主な API エンドポイント概要

| グループ | パス例 |
| :--- | :--- |
| **ヘルス / 統計 / 設定** | `/api/health`, `/api/stats`, `/api/site-settings`, `/api/cache/stats` |
| **音楽探索 / 再生** | `/api/music/explore`, `/api/music/search`, `/api/music/track/:id`, `/api/music/lyrics/:id`, `/api/music/audio-stream/:id`, `/api/music/oricon`, `/api/music/mood-bpm`, `/api/music/classical` |
| **AI / プレイリスト** | `/api/lyrics/translate-guide`, `/api/music/playlist/import`, `/api/collab/playlists/:code`, `/api/blend/create` |
| **ソーシャル / 同時試聴** | `/api/account/*`, `/api/social/*`, `/api/comments/:videoId`, `/api/party/rooms`, `/api/realtime/*`, `/api/connect/*` |
| **ポッドキャスト** | `/api/podcasts/discover`, `/api/podcasts/search`, `/api/podcasts/show`, `/api/podcasts/proxy-audio` |
| **共有オフライン** | `/api/shared-offline`, `/api/shared-offline/upload-*`, `/api/shared-offline/file/:id`, `/api/shared-offline/cover/:id` |
| **ダウンローダー** | `/api/freemake/probe`, `/api/freemake/formats`, `/api/freemake/download/*`, `/api/freemake/jobs/:jobId/*` |
| **管理コンソール** | `/api/admin/login`, `/api/admin/overview`, `/api/admin/site-settings`, `/api/admin/moderation/*`, `/api/admin/shared-offline` |
| **Tools Hub** | `/api/tools-app/*`（SoundCloak / ニコニコ / Choco-Abema 等の内蔵ルート） |

---

## デプロイ

### Render（Node.js サーバー）
`render.yaml` が同梱されています。
- **Build Command**: `npm install --include=dev && npm run build`
- **Start Command**: `npm start`
- **Health Check**: `/api/health`
- 必要な環境変数（例: `GEMINI_API_KEY`、`ADMIN_PASSWORD` 等）をダッシュボードで設定してください。

### Vercel
`vercel.json` と `api/index.ts` が同梱されています。
- `/api/*` は Serverless Function（`maxDuration: 30`）へリライトされます。
- 静的アセットおよび SPA ルーティングは `dist/` から配信されます。
- WebSocket はサーバーレスモードでは無効化され、HTTP ポーリング等で動作します。

### Google Apps Script（GAS）
```bash
npm run build:gas
```
`scripts/build-gas.ts` により、`dist/` とアセットを GAS 用にチャンク分割して `gas/` 配下へ出力します。`gas/` の内容を GAS プロジェクトへ反映して Web アプリとしてデプロイできます。

---

## ライセンス

現在このリポジトリには `LICENSE` ファイルが設定されていません。公開・再配布を行う場合は、用途に応じたライセンスファイル（MIT 等）を追加してください。
