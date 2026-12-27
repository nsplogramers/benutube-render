# BENUTUBE (Render版)

GAS版の画面をそのまま使い、サーバー処理だけを Node.js に置き換えた版です。追加パッケージは不要です。

## ファイル

| ファイル | 内容 |
| --- | --- |
| `server.js` | Webサーバー（画面の配信とAPI） |
| `youtube.js` | 検索・チャンネル・再生リスト・コメントなどの取得（旧 `Code.gs`） |
| `public/index.html` | 画面 |
| `public/bridge.js` | `google.script.run` / `history` の代わり |
| `render.yaml` | Renderの設定 |

## デプロイ手順

1. GitHubで新しいリポジトリを作り、このフォルダの中身をリポジトリの直下に置いてpushします（`public` フォルダの構成は保ってください）。
2. [Renderのダッシュボード](https://dashboard.render.com/) で **New** → **Blueprint** を選び、そのリポジトリを接続します。`render.yaml` が読み込まれます。
3. デプロイ完了後、`https://<サービス名>.onrender.com` を開きます。

Blueprintを使わない場合は **New** → **Web Service** で次を指定します。

| 項目 | 値 |
| --- | --- |
| Runtime | Node |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Health Check Path | `/healthz` |

## パスワード（任意）

公開URLは知っている人なら誰でも使えます。制限する場合は、Renderの **Environment** に `APP_PASSWORD` を追加してください。ブラウザの認証画面が出るので、ユーザー名は任意、パスワードに設定値を入力します。

## ローカルで動かす

Node.js 20以上で次を実行し、`http://localhost:10000` を開きます。

```
npm start
```

## 注意

- 動画の再生URLは、これまでどおり閲覧している端末（端末のIP）から取得します。サーバーは動画を中継しません。
- 検索などはRenderのサーバーからYouTubeへアクセスします。データセンターのIPは、YouTube側で制限される可能性があります。
- 無料プランは一定時間アクセスがないと停止し、次のアクセスで起動するまで時間がかかります。
- 登録チャンネル・履歴などはブラウザに保存されるため、GAS版のデータは引き継がれません。
