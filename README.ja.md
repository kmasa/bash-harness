# bash-harness

**ツールは2つ、モデルとの往復を少なく。** [Pi](https://pi.dev/) の標準コーディングツールを、コマンド実行・ファイル編集用の `bash` と画像確認用の `media` に置き換える拡張です。複数の操作を並列実行し、過去の出力も再利用。Freeform なら JSON 用のエスケープなしで Bash を直接記述。

[![Terra のリファクタリングのターン数（中央値）：標準 Pi は12、BH / JSON は3、BH / Freeform は3。](docs/terra.ja.svg)](#ベンチマーク)

標準 Pi と bash-harness の全 120 試行中 120 件が合格しました。[モデル別の結果](#ベンチマーク)

[English](README.md) · [使い方](USAGE.ja.md) · [AFK レビューと DeepSWE](#afk離席モード)

## Install

```sh
pi install npm:bash-harness
```

- **Linux**（x64 / arm64）・**macOS**（Intel / Apple silicon）：Bash・`curl`・`tar`・`sha256sum`（macOS は `shasum`）が必要
- **Windows**（x64）：標準の場所に [Git for Windows](https://gitforwindows.org/) をインストール。Windows 版 Pi から Git Bash を使用。WSL 不要
- **Ruby 4.0.10**：インストール時に自動取得・SHA-256 検証。Windows では OS 付属の `curl.exe`・`tar.exe` を使用
- インストールスクリプトの実行許可が必要。`bh summary`・`bh search` は `rg` を使用

## コンセプト

**BH / JSON — 複数の操作を 1 回のツール呼び出しにまとめる**

- 複数ファイルの読み取りをまとめて実行。続く編集とテストも 1 回の呼び出しで順に実行
- 差分の確認とテストなど、互いに依存しない処理は並列に実行
- コマンドの出力を ID 付きで保存。再実行せずに必要な行だけを再読

**BH / Freeform — Bash を JSON 文字列に変換せず、そのまま渡す**

- OpenAI Responses のカスタムツールを使い、改行や引用符を JSON 用にエスケープする処理をなくす
- JSON 版との違いは入力形式のみ。まとめて実行する仕組みや出力の保存は共通

**Esc で待機をやめても、処理は続きます。** フォアグラウンドで実行中の文はバックグラウンドに移り、同じブロックの後続の文はスキップされます。`bh wait` 中の Esc は待機だけを中断します。別の作業を進めてから、自動通知の ID を使い、`bh wait 002` のように再び待てます。[ジョブの確認と停止](USAGE.ja.md#バックグラウンドジョブと制限)

**実例：Bash の中で [`aaed`](aaed/README.md) を使い、Python のテストを追加**

同じ編集を 2 種類の入力形式で比較します。

JSON — 改行は `\n`、Python の引用符は `\"`

```json
{"input":"aaed tests/test_durations.py <<'EOF'\n@@30i\n    def test_signed_durations(self) -> None:\n        self.assertEqual(parse_duration(\"-0h30m\"), timedelta(minutes=-30))\n        self.assertEqual(parse_duration(\"-0s\"), timedelta(0))\nEOF"}
```

Freeform — 改行も引用符もそのまま

```bash
aaed tests/test_durations.py <<'EOF'
@@30i
    def test_signed_durations(self) -> None:
        self.assertEqual(parse_duration("-0h30m"), timedelta(minutes=-30))
        self.assertEqual(parse_duration("-0s"), timedelta(0))
EOF
```

## AFK（離席モード）

離席するときは `/bh afk on`。Bash を使った依頼では、エージェントは返事を待たず、与えられた権限の範囲で代替策を試します。最初の `AFK_TASK_DONE` の後、元の要件に戻って自作テストが見逃した反例を **1 回だけ**探します。疑わしい点はツールで検証し、必要に応じて修正します。既定はオフです。[設定と動作](USAGE.ja.md#bash-harness-の設定)

### DeepSWE：レビュー後に 6 課題が新たに合格、合格から不合格は 0 件

[採点済みの 102 課題](bench/hlb/results/0.5.5/hf-deep-055-fix/review.csv)で、**同じ AFK 試行**の初回 DONE 時点と最終パッチを採点しました。AFK オフとの独立比較ではありません。

| BH 0.5.5 · Qwen4-35B-A3B-FP8（high） | 初回 DONE | レビュー後 |
|---|---:|---:|
| 合格 | 51/102 | **57/102** |
| 合格率 | 50.00% | **55.88%（+5.88 ポイント）** |

**DeepSWE のコスト込み総合点で 29 構成中 1 位（94.02 点）**。合格率は 9 位、コストは 2 位でした。

[Harness Leaderboard v0.1.24](https://huggingface.co/spaces/harness-hub/harness-leaderboard) の単価を使い、正規化した合格率 70%・コスト効率 30% で集計。共通 102 課題で [BH のローカル計測](bench/hlb/results/0.5.5/hf-deep-055-fix/results.csv)（各 1 回）と公式の 28 構成（`rlm` を除き各 3 回）を比較した**非公式の順位**です。`python3 bench/hlb/board.py 055-fix` で再集計できます。

<details>
<summary>新たに合格した 6 課題とレビュー費用</summary>

| 課題 | 初回 DONE の新規要件テスト通過数 | 最終 |
|---|---:|---:|
| anko-default-function-arguments | 1/2 | 2/2 |
| arktype-json-schema-refs-dependencies | 23/25 | 25/25 |
| bandit-incremental-cache-control | 87/88 | 88/88 |
| dynamodb-toolbox-lazy-recursive-schemas | 15/37 | 37/37 |
| ink-grid-box-layout | 24/25 | 25/25 |
| pebble-durability-wait-apis | 13/59 | 59/59 |

Pebble では同期失敗時に処理が待ち続ける問題を再現し、待機側へのエラー伝播を修正して race テストまで実施。DynamoDB Toolbox では再帰スキーマのスタックオーバーフローと型の不備を修正しました。

一方、102 件中 98 件でパッチが変わり、部分点は 7 件改善・90 件変化なし・5 件悪化。追加時間の中央値は 2 分 8 秒でした。初回パッチの保存時刻とセッションの使用量から、初回 DONE までが $3.655、以降が $1.134（全体の 23.7%、**追加合格 1 件あたり $0.189**）と推定しました。総合点の計算とは異なり、ローカル計測の単価を使っています。

</details>

## ベンチマーク

Luna・Astra は BH 0.7.1 と 0.7.0 をそれぞれ使用しました。今回再計測したのは Luna の BH（JSON・Freeform）20 件のみです。標準 Pi 全件と Terra・Sol・Astra の BH 計 100 件は 0.7.0 計測時の結果です。

- 比較する 3 構成：標準 Pi（`stock-pi`）、BH / JSON、BH / Freeform
- 数値は各 5 回の中央値。棒の長さは課題・モデルごとに `stock-pi` を基準に表示
- 最終回答を含め、モデルの応答 1 回が 1 ターン。複数ツールを同時に呼び出しても 1 ターン

### 課題 1：バグ修正

![バグ修正の時間・ターン数・推定コスト](docs/openai-bugfix.ja.svg)

### 課題 2：リファクタリング

![リファクタリングの時間・ターン数・推定コスト](docs/openai-refactor.ja.svg)

<details>
<summary>計測条件・課題別の合格数</summary>

- [pi-harness-eval](https://github.com/pungggi/pi-harness-eval) の2課題を各モデル・各構成で5回ずつ実行
- 環境：Pi 1.10.0、OpenAI Responses、推論強度 medium
- AFK オフ、最大 24 並列。計測バッチ（標準 Pi / BH）：Luna: 20261230-093128 / 20261230-100813; Terra: 20261230-093128 / 20261230-093128; Sol: 20261230-093128 / 20261230-093128; Astra: 20261230-093128 / 20261230-093128
- BH の比較条件：プロンプトと実行処理を揃え、入力形式のみ変更
- 不合格の回も含め、指標ごとに中央値を算出
- 採点した試行内の再試行待ち時間は所要時間に含め、エラー応答はターン数に含めない
- API 中断で未採点の Luna / BH JSON / バグ修正 / #1（`Request blocked.`）だけを同条件で 1 回再計測し、再計測分のみ集計しました。採点済みの試行はやり直していません。
- 推定コスト：Pi の記録値（実際の請求額とは異なる場合あり）
- 合格数：バグ修正: stock Pi 20/20, BH / JSON 20/20, BH / Freeform 20/20; リファクタリング: stock Pi 20/20, BH / JSON 20/20, BH / Freeform 20/20

</details>

### 掲載値の検算と追試

Git で取得したリポジトリのルートから実行。最後の行に表示される HTML の絶対パスをブラウザで開く。

**掲載値を検算** — [全120件の記録](benchmark/published.csv)から中央値と合格数を再集計。Python 3.11+ のみ。API キー・Docker 不要。

```sh
./benchmark/run.sh published
```

**自分のモデルで追試** — 課題 2 を標準 Pi と手元の BH / JSON で各1回。API 料金が発生。

- Docker を起動し、Chat Completions 用の `EVAL_API_KEY`・`EVAL_BASE_URL`・`EVAL_MODEL` を環境変数に設定
- 掲載グラフと異なり、Freeform を含まない2構成での比較。[課題・回数の指定と再開方法](benchmark/README.md)

```sh
./benchmark/run.sh
```

## 圧縮

### 自動圧縮と `/compact` の置き換え

- **対象**：Pi の自動圧縮と引数なしの `/compact`
- **方式**：LLM による要約なし。自動圧縮のタイミングは Pi の設定どおり

- **チャット**：最初の発言を全文残し、別枠で新しい発言から順に 5k トークン以内まで保持
- **間の発言**：発言者と原文リンクに置き換え。作業途中の返答も発言単位で再読可能
- **ツール**：直近 2k トークン以内を保持。並列呼び出しと結果は一組として扱い、途中で切らない
- **例外**：追加指示付きの `/compact` は Pi 標準の要約
- **一時解除**：`/bh compact off` で自動・手動ともに Pi 標準に切り替え

### ツール履歴の自動カットオフ

- `/compact` とは別に、ユーザー本文を残したまま古いツール呼び出しと結果をモデル入力から除外
- 自動・手動カットオフ時はツール呼び出しに伴う進捗文を除き、9行以上の回答は先頭3行と末尾5行を保持。原文は `cat "$bh/chat/ID"`、コマンドIDは `bh history` で確認可能
- `U2k A12k T10k @6k`：ユーザー本文・アシスタント本文・ツール・予告までの推定残量。k 表示は切り上げ。1k 未満は `@1k<`。会話 30k は警告のみ
- U+A+T が既定で 30k に達すると `@15t`。以後 10k 増すごとに削除範囲を再予告。猶予は短縮のみで、並列呼び出しも 1 ターン。
- 最後に予告した範囲までを除外。モデル上限の 90% では即時除外。保存した Bash 出力は Pi の再起動まで ID で再読可能

[設定と `/bh` コマンド](USAGE.ja.md#bash-harness-の設定)
