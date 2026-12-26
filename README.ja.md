# bash-harness

[English](README.md) · [使い方](USAGE.ja.md)

[Pi](https://pi.dev/) の組み込みツールを `harness` に切り替える拡張です。独立した Bash ブロックの並列実行、バックグラウンドジョブ、コマンドを再実行せずに出力の一部だけを読み直す操作ができます。他の拡張のツールは引き続き使えます。

**Bash は確認なしで Pi と同じ権限で実行されます。** サンドボックスではありません。信頼できる作業場所か、隔離した環境で使用してください。

## インストール

```sh
pi install git:github.com/kmasa/bash-harness
pi
```

プロジェクトだけに導入する場合は `install` の後に `-l` を追加します。二重読み込みを避けるため、手動の `-e …/index.ts` 指定は外してください。

起動後、Pi に **「`seq 22` を実行して、再実行せずに保存した出力 ID で10〜12行目を見せて」** と頼んでみてください。`bh skill` を実行してもらうとコマンドの早見表を確認できます。`bh` と `edit` はハーネス内の PATH に入り、システム全体にはインストールされません。

## 動作環境

- Linux x64（動作確認済み）または arm64（ランタイム取得に対応、実機未検証）。[Windows ネイティブ対応は Issue #1](https://github.com/kmasa/bash-harness/issues/1) で追跡しています。
- Pi、使用する Pi がサポートする Node.js 22 以降、npm、Git、Bash、curl、tar、gzip、`sha256sum`。
- ファイル探索・検索に使う `rg` は Pi の `<agentDir>/bin` または PATH から利用します。非対話実行などでどちらにもない場合は ripgrep を用意してください。

npm 依存は Pi がインストールします。`postinstall` が Homebrew Portable Ruby 4.0.10 を `ghcr.io` から取得し、SHA-256 を照合して `runtime/` に展開します。使うのは `capture.rb`、`bh`、`edit` だけで、シェルの Ruby は切り替わりません。Ruby、Python、ria の事前インストールは不要です。

インストールスクリプトが無効なら、導入先のパッケージディレクトリで `bash install-ruby.sh` を実行してください。専用ランタイムがない場合は PATH の `ruby` を使います。

## セッションの動作

初回の依頼時に、プロジェクトの目次や依頼に合致するソースファイルを画面に表示せずモデルに送ることがあります。自動圧縮は無効になり、代わりに[トークン予算](USAGE.ja.md#コンテキスト予算)に応じて古いツール呼び出しと結果をモデル入力から除外します。手動圧縮は可能です。

## 更新・削除

```sh
pi update git:github.com/kmasa/bash-harness
pi remove git:github.com/kmasa/bash-harness
```

目的に合う片方だけを実行し、Pi を再起動してください。プロジェクト限定の導入を削除する場合は `pi remove -l git:github.com/kmasa/bash-harness` を使います。
