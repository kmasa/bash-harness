# bash-harness

[Pi](https://pi.dev/) で、調査から修正、テストまでを少ない往復で進めるための拡張です。長い作業でも、同じセッションで前のログや決定事項を参照しながら続きを頼めます。

[![Astra の推定コスト中央値は BH が $1.59、標準 Pi が $6.10。全6試行で76件すべてのテストに合格。](docs/rapid3-astra.ja.svg)](#rapid3)

**Astra で cattrs の課題を実行したところ、BH と標準 Pi はともに3回すべて合格しました。BH の推定コスト中央値は標準 Pi より $4.51（73.9%）低くなりました。**

Linux で普段から Pi を使っているなら、[実行環境（Docker など）](benchmark/README.md#rapid3) が揃っていれば、Pi の追加設定なしで次のコマンドで確認できます。拡張のインストールも不要です。

```sh
git clone https://github.com/kmasa/bash-harness.git
cd bash-harness
./benchmark.sh
```

./benchmark.sh -n 3 での実行例

![alt text](docs/image.png)

Pi に保存したモデル・推論強度・認証を使い、同じ課題を拡張なし・ありで各1回、並列に実行します。モデルの利用枠を使う前に確認があります。結果はテストの合格数、時間、トークン数、単価がわかる場合は推定コストで比較できます。

[![推定コスト中央値の差額（BH − 標準 Pi）。Astra −$4.5056、Sol −$0.3069、Terra ＋$0.2788 は両構成とも3回すべて合格。Luna ＋$0.0166 は両構成とも合格なし。](docs/rapid3-models.ja.svg)](#rapid3)

**コストを抑えるなら GPT-6.2 Sol 以上を推奨します。** 左（−）は BH で標準 Pi より安くなった場合、右（＋）は高くなった場合です。今回の cattrs 課題では、Terra と Luna で BH が逆効果でした。推定コストの中央値はそれぞれ標準 Pi の約4.8倍、約2.1倍で、合格数は増えませんでした。

[English](README.md) · [使い方](USAGE.ja.md) · [Astra の計測条件とデータ](#rapid3) · [4モデルの比較](#ベンチマーク)

## インストール

```sh
pi install npm:bash-harness
```

導入後も、普段どおり Pi に作業を頼んでください。標準のファイル操作に代わり、Pi は Bash で調査・編集・テストを行います。ローカル画像も確認できます。

**実行前に：** Bash は Pi と同じ権限で、コマンドごとの確認なしに動きます。初回の依頼に関連するファイル情報が、チャットに表示されずにモデルへ送られることがあります。

<details>
<summary>対応 OS と必要なツール</summary>

- **Linux**（x64 / arm64）・**macOS**（Intel / Apple silicon）：Bash・`curl`・`tar`・`sha256sum`（macOS は `shasum`）が必要
- **Windows**（x64）：標準の場所に [Git for Windows](https://gitforwindows.org/) をインストール。Windows 版 Pi から Git Bash を使用。WSL 不要
- **Ruby 4.0.10**：インストール時に自動取得・SHA-256 検証。Windows では OS 付属の `curl.exe`・`tar.exe` を使用
- インストールスクリプトの実行許可が必要。`bh summary`・`bh search` は `rg` を使用

</details>

## コスト削減の仕組み

### Bash セッション

1コマンドずつツールを呼び出す代わりに、Pi は1回の呼び出しで複数行の Bash を実行できます。たとえば、失敗したテストの対象関数を実装とテストの両方から探すなら、こう書けます。

```bash
name=parse_duration
for dir in src tests; do
  rg -n "$name" "$dir"
done
```

同じ呼び出しの中では、各行が1つのシェルで上から順に実行されます。変数や `for` ループなど、モデルが学習したシェルスクリプトの書き方をそのまま使えます。処理を無理にワンライナーに詰め込むための推論も、コマンドごとに結果を受け取って次の指示を出す往復も減らすのが狙いです。

<details>
<summary>長い作業を同じ Pi セッションで続けるには</summary>

「さっき落ちたテストのログを見て、原因を直して」と頼むとき、ログを貼り直す必要はありません。Bash の出力には `003` のような ID が付きます。Pi は `bh log 003 -k 'error'` で、テストを再実行せずにエラーを探せます。

- **テストを待つ間に別の依頼をする。** Bash の実行中に `Esc` を押すと、実行中のコマンドはバックグラウンドで続き、同じブロックの残りはスキップされます。終了すると Pi に通知が出ます。[ジョブの確認と停止](USAGE.ja.md#バックグラウンドジョブと制限)
- **長い会話で決めたことを残す。** `/bh memo` で、方針や残りの作業を Pi と共有できます。古いツール出力がモデルの入力から外れても、メモは再び渡されます。ログを ID で読み返せるのは Pi を終了するまでです。
- **圧縮後に経緯をたどる。** 自動圧縮と引数なしの `/compact` では、最初の依頼と直近の会話を残し、途中の発言は原文をたどれるようにします。標準の要約に戻すには `/bh compact off` を使います。[設定とコマンド](USAGE.ja.md#bash-harness-の設定)

</details>

### Freeform

たとえば「負の時間を扱うテストを追加して」と頼むと、モデルは引用符や改行を含むコードを Bash に渡します。JSON では、コマンド全体を文字列にするために `"` や改行をエスケープします。Freeform なら、ターミナルに貼るのと同じ形で書けます。

Freeform は OpenAI Responses の対応モデルで使えます。JSON でも、複数のコマンドをまとめて実行したり、ログを読み返したりできます。[4モデルでの時間・コスト比較](#json-vs-freeform)

<details>
<summary>コード例：同じテストを JSON と Freeform で追加する</summary>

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

</details>

### aaed

[`aaed`](aaed/README.md) は、`sed` や `ed` をもとにした編集用の小さな言語（DSL）です。モデルが学習した行番号や正規表現による範囲指定を活かして、ファイル全体を書き直さずに変更箇所だけを指定できます。

「`config.py` に設定の説明を足して、タイムアウトを30秒にして」と頼むと、Pi は `bh view` で行番号を確認し、次のように2か所をまとめて編集できます。

```bash
aaed config.py <<'EOF'
@@1i
# Network settings
@@/^TIMEOUT = /c
TIMEOUT = 30
EOF
```

`ed` と違い、1回の編集では行番号も正規表現も**編集前のファイル**を参照します。先頭に行を足しても、後の指定はずれません。

編集直後に Pi に返るプレビューです。`+` は追加、`*` は置換を示します。先頭に1行追加したので、元の3行目にあった `TIMEOUT` は4行目に移っています。

```text
+1 # Network settings   |
 2 HOST = "localhost"   |
 3 PORT = 8080          |
*4 TIMEOUT = 30
 5 RETRIES = 3          |
```

置換した行は全文を表示し、前後の文脈は最大3行ずつ返します。`|` が付く周辺行や追加・削除行は、行番号を含めて先頭24文字まで。ファイルを丸ごと読み直さずに、変更内容と位置を確認できます。

## ベンチマーク

### JSON vs Freeform

**JSON と Freeform で、同じ Bash をどう渡すか。** 両課題とも、推定コストの中央値は Terra・Sol・Astra では Freeform のほうが低く、Luna では JSON のほうが低くなりました。合格数は JSON が 40/40、Freeform が 39/40 でした。

全4モデルで BH 0.7.5 を計測しました。

- 図は BH / JSON と BH / Freeform の各5回の中央値。棒の長さは同じ課題・モデル・指標の中で比較
- [全120試行の CSV](benchmark/published.csv) には標準 Pi も収録。標準 Pi と比べると、BH はバグ修正の8比較中3件で高く、リファクタリングの全8比較で低コストでした。全120試行中 119 件が合格しました。
- 最終回答を含め、モデルの応答 1 回が 1 ターン。複数ツールを同時に呼び出しても 1 ターン

#### 課題 1：バグ修正

![バグ修正の時間・ターン数・推定コスト](docs/openai-bugfix.ja.svg)

#### 課題 2：リファクタリング

![リファクタリングの時間・ターン数・推定コスト](docs/openai-refactor.ja.svg)

<details>
<summary>計測条件・課題別の合格数</summary>

- [pi-harness-eval](https://github.com/pungggi/pi-harness-eval) の2課題を各モデル・各構成で5回ずつ実行
- 環境：Pi 1.10.0、OpenAI Responses、推論強度 medium
- BH の比較条件：プロンプトと実行処理を揃え、入力形式のみ変更
- 不合格の回も含め、指標ごとに中央値を算出
- 採点した試行内の再試行待ち時間は所要時間に含め、エラー応答はターン数に含めない
- AFK オフ、最大24並列。全4モデル共通の計測バッチ（標準 Pi・BH）：20270101-022253。
- 計測の管理プロセスが停止した時点で実行中だった24件は、完了後の作業ツリーを再実行せずに採点しました。所要時間は PID ファイルと最終イベントの記録時刻から推定しました。
- API 中断で未採点の 1 件だけを同条件で再計測し、中断分を除き再計測結果を集計（不合格は再計測なし）：Luna / BH JSON / リファクタリング / #2
- 推定コスト：Pi の記録値（実際の請求額とは異なる場合あり）
- 合格数：バグ修正: stock Pi 20/20, BH / JSON 20/20, BH / Freeform 20/20; リファクタリング: stock Pi 20/20, BH / JSON 20/20, BH / Freeform 19/20

</details>

#### 掲載値を検算する

Python 3.11 以降があれば、[全120試行の記録](benchmark/published.csv) から中央値と合格数を再集計できます。API キーや Docker は不要です。最後に表示される HTML のパスをブラウザで開いてください。

```sh
./benchmark/run.sh published
```

### Rapid3

4モデルで同じ cattrs 課題を、標準 Pi と BH 0.7.5（`e6e0b6ff`）で各3回実行しました。推論強度は medium、上限は各1,200秒です。推定コストの中央値には不合格の試行も含めています。

- **Astra と Sol** は両構成とも全試行で合格し、BH のほうが低コストでした。
- **Terra** も両構成とも全試行で合格しましたが、BH のコストは標準 Pi の約4.8倍でした。
- **Luna** は BH のコストが約2.1倍で、通過したテスト数も平均で標準 Pi の 40/76 件に対し BH は 36.3/76 件でした。どちらも課題を解決できていないため、解決までのコストは比較できません。

[全24試行の CSV](benchmark/rapid3-models.csv) · [比較図の再生成コード](benchmark/rapid3-models.py)

#### Astra の内訳

**Astra で cattrs の部分復旧機能を実装。** データの一部を変換できなくても、変換できた箇所を回収する課題です。

| 構成 | 1回目 | 2回目 | 3回目 | 76テストすべてに合格 |
|---|---:|---:|---:|---:|
| **bash-harness 0.7.5** | $1.48 | $1.59 | $2.84 | **3/3** |
| 標準 Pi | $6.24 | $6.10 | $4.94 | 3/3 |

- DeepSWE Lite の `cattrs-partial-structuring-recovery` 1課題を GPT-6.3 Astra medium で各3回。独自のローカル計測で、公式順位や全課題の平均ではありません。
- 終了時の作業ツリーを新規69件・既存7件のテストで採点。全6試行が上限の1,200秒以内に終了しました。
- 金額は推定値で、削減率は丸める前の中央値から算出しました。

[全6試行の CSV](benchmark/rapid3-astra.csv) · [図の再生成コード](benchmark/rapid3-astra.py)（`python3 benchmark/rapid3-astra.py`）

普段の Pi に設定したモデル・推論強度・認証で比較します。Linux と Docker が必要です。リポジトリのルートで実行してください。

```sh
./benchmark.sh           # 各1回を並列実行（-n 1 -j 2）。モデル送信前に確認
./benchmark.sh -j 1      # Vanilla Pi と BH を交互に逐次実行
./benchmark.sh -n 3      # 各3回の中央値で比較
./benchmark.sh --check   # 掲載条件のローカル疎通確認。ログイン・モデル送信なし
./benchmark.sh --rapid3  # 上限1,200秒で各3回 → CSV・日英グラフ
```

比較には固定版 Pi と Git HEAD の BH を使用し、他の拡張は両側で無効にします。認証情報はホストに残ります。`--rapid3` は Astra を利用できる Pi の OpenAI ログインが必要です。別途 API キーは不要です。

[必要な環境・費用の計算方法・再開手順](benchmark/README.md#rapid3)
