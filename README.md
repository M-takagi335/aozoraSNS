# 文の栞（仮称）

青空文庫の文学作品を、一文ずつ縦または横書きで読む静的 PWA です。アカウント、広告、アクセス解析、有料 API は使いません。青空文庫の非公式アプリです。

## 機能

- 作品・著者・読み仮名の検索、公式分類や読書時間による絞り込み、本棚と作品詳細
- 縦書きと横書き、ルビ、スワイプ・ホイール・上下キー、長文内のスクロール
- 作品ごとの読書再開、読了、お気に入り作品・文章、読書時間・閲覧数
- 表示設定、JSON バックアップ、取得済み本文の個別削除、オフラインでの再読

## 起動とテスト

Python 3.10 以上、Git、テスト用に Node.js 22 以上を使用します。追加パッケージは不要です。

```sh
python scripts/build.py
python -m http.server 4173 --bind 127.0.0.1 --directory dist
```

ブラウザで `http://127.0.0.1:4173/` を開きます。初回生成では一括テキストの取得と公式データとの差分取得があるため時間がかかります。

```sh
npm test
python -m unittest discover -s tests
```

## データの取得と更新

1. [青空文庫の公開中作家別作品一覧拡充版（UTF-8）](https://www.aozora.gr.jp/index_pages/person_all.html) を作品 ID で集約します。
2. 作品の著作権フラグが全行で「なし」で、関係者に保護対象の印や役割の不明な行がない場合に取り込みます。各版は作品 ID ごとに区別し、副題や文字遣いを一覧に表示します。外部の配信先のみが登録されている作品は、再配布条件を青空文庫のデータだけで確認できないため除外報告に記録します。
3. [青空文庫公式 GitHub](https://github.com/aozorabunko/aozorabunko) は開発時点で取得できませんでした。既存の公式 XHTML アーカイブがあれば `--source /path/to/archive` を使えます。既定では [aozorahack のテキスト一括ミラー](https://github.com/aozorahack/aozorabunko_text) を使い、ミラーにないファイルのみ公式サイトから逐次取得します。ローカルのミラーとダウンロード済み一覧は `--texts`、`--csv` で指定できます。公式サイトへの追加リクエストを避けたい場合は `--mirror-only` を指定できます。こちらは収録確認や開発用です。
4. 本文を安全なテキスト・ルビ情報に変換して文に分け、検索用の `dist/data/catalog.json` と作品ごとの `dist/data/works/*.gz` を生成します。ブラウザは選んだ作品の本文を取得し、取得済み本文のみをキャッシュします。
5. `catalog-report.json` に除外理由と代替表示した外字・画像を記録します。再実行時は前回ローカル生成した一覧と照合し、前回収録した作品を変換できない場合は公開用データを更新しません。以前の一覧ファイルは `--previous` でも指定できます。

## Vercel 公開

接続済みのリポジトリを選び、Root Directory をリポジトリ直下に設定します。Framework Preset は Other、ビルドコマンドは `python3 scripts/build.py`、出力先は `dist` です。`vercel.json` に設定済みです。まず Preview の生成ログで収録数を確認し、作品詳細・本文・ホーム画面追加とオフライン再起動を確認してから Production に反映します。

GitHub Actions は日本時間の毎日 04:35 頃に取得・変換・テストを実行します。Vercel の Production ブランチ用 Deploy Hook を作り、GitHub Actions のリポジトリシークレット `VERCEL_DEPLOY_HOOK` に登録すると、生成成功後に Vercel 側の再ビルドが始まります。手動実行は Actions の「青空文庫カタログ」から行えます。失敗時は Action のログを確認し、成功時は `catalog-report` アーティファクトを確認します。Vercel は新しいビルドに失敗した際に直前の Production を維持します。日次フックを設定しない場合、Vercel は Git 更新時にビルドします。

他の静的ホスティングでも `dist/` を配信できます。GitHub Pages では [サイトのサイズ制限](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) を確認し、Actions のカスタム公開に `dist/` を使ってください。Vercel では Git のビルド出力として公開し、CLI のソースアップロードに本文一式を含める必要はありません。[Vercel の容量・ビルド制限](https://vercel.com/docs/limits)

## ファイル構成

| 場所 | 内容 |
| --- | --- |
| `web/` | 画面、読書操作、データ保存、PWA、アイコン |
| `scripts/build.py` | CSV 照合、XHTML 変換、文分割、索引生成 |
| `scripts/sources.py` | 青空文庫ファイル取得、テキスト版のルビ・注記処理 |
| `scripts/icons.py` | PWA 用 PNG アイコン生成 |
| `tests/` | Python・JavaScript 自動テスト |
| `.github/workflows/catalog.yml` | テストと日次データ更新 |
| `web/PRIVACY.md`・`web/SOURCES.md` | プライバシー、出典、権利情報 |

## 判断と既知の制限

- 短編・長編の境界は 2 万字とし、推定読書時間は毎分 400 字です。分類は元の日本十進分類（NDC）を使い、未分類の作品へ分類を追加しません。
- 読書時間は画面が表示されている間に計測し、最後の操作から約 2 分で止まります。長文の読み返しは延べ閲覧と重複を除いた閲覧に分けて集計します。
- 更新後は文章の内容と原文の位置を照合します。同文が複数あり位置を特定できない場合、読書再開は先頭から行い、名文集からの移動はエラーを表示します。
- 画像として収録された外字や未解決の外字は説明付きで代替表示します。一部の複雑な組版・挿絵は原典の図書カードや原文で確認してください。
- 端末のデータはブラウザの保存領域に依存します。設定のバックアップを使用できます。圧縮本文の読書には、gzip の DecompressionStream を備える主要ブラウザが必要です。
- 実データの権利判定は青空文庫の公式フラグに基づきます。公開対象外になった作品は次回の一覧から外れます。異なる法域の権利を独自に認定する仕組みはありません。
