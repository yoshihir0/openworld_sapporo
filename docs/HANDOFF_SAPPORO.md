# 札幌版（CITY MAP SAPPORO）引き継ぎ資料

`poruruba/openworld_citymap`（MIT License）をベースに、札幌中心部を舞台にした **CITY MAP SAPPORO** へのカスタマイズ内容・運用手順・今後の拡張ポイントをまとめています。

---

## 1. 主な変更点（ベースからの差分）

| ファイル | 内容 |
| --- | --- |
| [src/world/cells.ts](file:///src/world/cells.ts) | デフォルトマップを `p4305393_14134634`（札幌市中央区大通西）に変更 |
| [src/ui/firstMap.ts](file:///src/ui/firstMap.ts) | 位置情報取得失敗時のフォールバック座標・案内文を札幌・大通公園に変更 |
| [index.html](file:///index.html) | ページタイトル・アプリ名を `CITY MAP SAPPORO` に変更 |
| [src/world/landmarks.ts](file:///src/world/landmarks.ts) | `tvtower`・`clocktower` 種別を追加し、`p4305393_14134634` に観覧車（ノルベサ nORIA）・さっぽろテレビ塔・札幌市時計台を登録 |
| [src/world/SapporoLandmarks.ts](file:///src/world/SapporoLandmarks.ts) | さっぽろテレビ塔（147.2m、夜間点灯・航空障害灯点滅）および札幌市時計台（19.8m、4面時計盤夜間点灯）のプロシージャル 3D モデルを新規作成 |
| [src/world/City.ts](file:///src/world/City.ts) | `tvtower` / `clocktower` と重複する位置の汎用ビル押し出しをスキップ |
| [src/Game.ts](file:///src/Game.ts) | 札幌マップ開始時の初期スポーン地点を大通公園西3丁目（テレビ塔向き）、ヘリコプター配置を大通公園西2丁目に設定し、ランドマークの夜間アニメーションを更新 |
| [src/world/Fuji.ts](file:///src/world/Fuji.ts) | 遠景の山を複数峰対応にし、札幌・北海道エリアでは南西の地平線に **羊蹄山（蝦夷富士）** を描画（本州では従来通り富士山） |
| [src/entities/car/models.ts](file:///src/entities/car/models.ts) | ナンバープレートを `札幌 330` / `札幌 300` / `札幌 800` / `札幌 200`、消防・救急車両表記を `札幌市消防局` / `SAPPORO FIRE DEPT. AMBULANCE` に変更 |
| [tools/fetch_map.py](file:///tools/fetch_map.py) | Overpass API のフォールバックミラー追加と、OSM タグ内の不正 UTF-8 バイト回避（`errors='replace'`）を追加 |
| [tools/make_public.py](file:///tools/make_public.py) | `npm run build:public` のデフォルト対象マップを `p4305393_14134634` に変更 |
| [.gitignore](file:///\.gitignore) | 初期マップ `public/maps/index.json` と `public/maps/p4305393_14134634/` のみ Git 追跡対象にし、追加取得する他マップは引き続き除外 |
| [wrangler.jsonc](file:///wrangler.jsonc) | Cloudflare Workers（Static Assets）向けのデプロイ設定を追加 |

---

## 2. 収録済みマップデータ

- **マップ ID**: `p4305393_14134634`（中心座標: `43.05393, 141.34634`、2km × 2km）
- **収録スポット**: 大通公園、さっぽろテレビ塔、札幌市時計台、すすきの、ノルベサ（nORIA）、創成川、中島公園
- **データ規模**: 建物 5,222 棟、店舗 140 軒、札幌市電線路あり（`npm run check:roads` での高さ不整合 0 件）
- **サイズ**: `public/maps/p4305393_14134634/` 合計約 6.6 MB（`citymap_public/` 全体で約 10.4 MB）

---

## 3. ローカル環境での起動・開発

### 起動（初期マップのまま遊ぶ）
リポジトリに札幌中心部マップが含まれているため、Node.js（20.19 以上）のみで起動できます。

```bash
npm install
npm run dev
```

- ゲーム画面: `http://localhost:5173`
- マップエディタ: `http://localhost:5173/editor.html`

### 隣接マップを追加ダウンロードする場合
JR 札幌駅・北海道大学方面（北隣など）や他地域を追加するには Python 3 と依存パッケージが必要です。

```bash
pip install numpy requests Pillow
```

起動後、ゲーム内の「マップ選択」またはマップ端到達時のダイアログから追加ダウンロードできます。

---

## 4. Cloudflare Workers へのデプロイ

[wrangler.jsonc](file:///wrangler.jsonc) が設定済みのため、以下のコマンドで公開用ビルドとデプロイができます。

```bash
npm run build:public
npx wrangler deploy
```

- **Workers Builds（GitHub 連携）を使う場合**:
  - ビルドコマンド: `npm run build:public`
  - デプロイコマンド: `npx wrangler deploy`
- **公開版の制約**: 静的配信となるため、公開サイト上では「新規マップのダウンロード」と「マップエディタの保存」は無効になります。

---

## 5. 今後の拡張アイデア（引き継ぎメモ）

- **隣接エリアの事前収録**: 北側の JR 札幌駅・北海道大学（`p4307196_14134634` 付近）や円山公園・藻岩山方面も `fetch_map.py` で事前取得して同梱すると、公開版でも移動範囲が広がります。
- **札幌固有の演出・車両**:
  - 札幌市電の路面電車モデル化（現在は汎用の「はなあかり」型 3 両編成が走行）
  - 北海道庁旧本庁舎（赤れんが庁舎）や JR タワーの専用 3D ランドマーク化
  - 冬季（積雪・雪まつり）モードの追加
