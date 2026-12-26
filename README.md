# bash-harness

Pi の組み込みツールを `harness` に切り替え、Bash の並列実行、コマンドごとの出力保存・再読、バックグラウンド実行を提供する拡張です。

**Bash は確認なしで Pi と同じ権限で実行されます。** サンドボックスではありません。信頼できる環境で使用してください。

## インストール

Linux (x86_64 / arm64) 向け。Pi、Git、Node.js 22 以降、npm、Bash、curl、tar、gzip、sha256sum が必要です。

`postinstall` が Homebrew Portable Ruby 4.0.10 を ghcr.io から取得し、SHA-256 を照合して `runtime/` に展開します。`capture.rb`、`bh`、`edit` 専用で、シェルの PATH に Ruby は追加しません。Python は不要です。インストールスクリプトが無効なら拡張ディレクトリで `bash install-ruby.sh` を実行してください。専用 Ruby がなければ PATH の Ruby を使います。

`rg` は Pi の `<agentDir>/bin` または PATH から利用します。非対話実行などでどちらにもなければ ripgrep を別途用意してください。

```sh
pi install git:github.com/kmasa/bash-harness
pi
```

プロジェクトだけで使う場合は `pi install -l git:github.com/kmasa/bash-harness`。
既存の `-e .../index.ts` 指定は外してください。npm 依存は Pi がインストールし、`bh` と `edit` はハーネス内の PATH に追加されます。ria は不要です。

起動後に「`bh skill` を実行して使い方を確認して」と依頼してください。
詳しくは [使い方](USAGE.md) を参照してください。

```sh
pi update git:github.com/kmasa/bash-harness
pi remove git:github.com/kmasa/bash-harness
```
