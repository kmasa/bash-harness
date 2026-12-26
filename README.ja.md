# bash-harness

**ツールをひとつに、モデルとの往復を少なく。** [Pi](https://pi.dev/) の標準ツール `bash`・`edit`・`read` などを拡張版の `bash` に置き換える拡張。複数の操作を並列実行し、過去の出力も再利用。Freeform なら JSON 用のエスケープなしで Bash を直接記述。

[![Terra のリファクタリング：標準 Pi は 160 秒・12 ターン、BH / JSON は 62 秒・2 ターン、BH / Freeform は 54 秒・2 ターン。](docs/terra.ja.svg)](#ベンチマーク)

標準 Pi と BH は別の時間帯に計測。標準 Pi の API 過負荷エラー 2 件の再試行時間を含む。[全モデルの結果と合格数](#ベンチマーク)

[English](README.md) · [使い方](USAGE.ja.md)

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

**実例：Bash の中で Ruby の `edit` を使い、Python のテストを追加**

バグ修正の計測で両形式のモデルが生成したコードから、共通部分を抜き出して短縮。

JSON — 改行は `\n`、Python の引用符は `\"`

```json
{"input":"#!bash\nedit tests/test_durations.py <<'RB'\ninsert 30, %q{    def test_signed_durations(self) -> None:\n        self.assertEqual(parse_duration(\"-0h30m\"), timedelta(minutes=-30))\n        self.assertEqual(parse_duration(\"-0s\"), timedelta(0))}\nRB"}
```

Freeform — 改行も引用符もそのまま

```bash
#!bash
edit tests/test_durations.py <<'RB'
insert 30, %q{    def test_signed_durations(self) -> None:
        self.assertEqual(parse_duration("-0h30m"), timedelta(minutes=-30))
        self.assertEqual(parse_duration("-0s"), timedelta(0))}
RB
```

## ベンチマーク

- 比較する 3 構成：標準 Pi（`stock-pi`）、BH / JSON、BH / Freeform
- 数値は各 5 回の中央値。棒の長さは課題・モデルごとに `stock-pi` を基準に表示
- 最終回答を含め、モデルの応答 1 回が 1 ターン。複数ツールを同時に呼び出しても 1 ターン

### 課題 1：バグ修正

![バグ修正の中央値。標準 Pi の 5〜6 ターンに対し、BH / JSON は 3〜4 ターン、BH / Freeform は 3 ターン。両方式とも全モデルで標準 Pi より短時間。](docs/openai-bugfix.ja.svg)

### 課題 2：リファクタリング

![リファクタリングでは全 4 モデルで Freeform が標準 Pi より 36〜66% 短縮。8〜12 ターンから 2〜4 ターンに減少。](docs/openai-refactor.ja.svg)

<details>
<summary>計測条件・課題別の合格数</summary>

- [pi-harness-eval](https://github.com/pungggi/pi-harness-eval) の2課題を各モデル・各構成で5回ずつ実行
- 環境：Pi 1.10.0、OpenAI Responses、推論強度 medium
- 計測日：2026-12-26。BH と標準 Pi は別の時間帯にそれぞれ最大 24 並列で実行
- BH の比較条件：プロンプトと実行処理を揃え、入力形式のみ変更
- 不合格の回も含め、指標ごとに中央値を算出
- API 過負荷による再試行の待ち時間も所要時間に含める。エラー応答はターン数に含めない
- 過負荷エラー：Terra のバグ修正（BH / Freeform）とリファクタリング（標準 Pi）で各 2 件
- 推定コスト：Pi の記録値（実際の請求額とは異なる場合あり）
- バグ修正の合格数：標準 Pi 19/20、BH / JSON 20/20、BH / Freeform 20/20
- リファクタリングの合格数：標準 Pi 20/20、BH / JSON 18/20、BH / Freeform 19/20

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

- `/compact` とは別に、チャットを残したまま古いツール呼び出しと結果だけをモデル入力から除外
- `@N` はカットオフまでの残りターン数。モデルの応答 1 回で 1 ターン。並列で複数のツールを呼んでも 1 ターン
- 除外後も現在のセッション内では、保存済みの Bash 出力を ID で再読可能。Pi の再起動後は復元不可

| 全ツールの合計（初期設定） | 残りターン | カットオフ対象 |
|---|---|---|
| 30k 到達 | `@10` | この時点までの履歴を予約 |
| 60k 到達 | 最大 `@5` | 60k 到達時点まで対象を拡大 |
| 90k 到達 | `@1` | 90k 到達時点まで対象を拡大 |

すでに `@3` なら、60k に達しても `@5` には戻らない。

### トークン表示の読み方

- `C13k/30k`：チャット本文は推定 13k。30k は警告のみで、自動圧縮の条件とは別
- `T38k/30k@8`：ツール呼び出しと結果は推定 38k。30k で予約したカットオフまで残り 8 ターン

[設定と `/bh` コマンド](USAGE.ja.md#bash-harness-の設定)
