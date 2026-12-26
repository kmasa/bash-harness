#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
version=4.0.10
# Homebrew/brew: Library/Homebrew/vendor/portable-ruby-{x86_64,arm64}-linux
case "$(uname -m)" in
  x86_64) sha=de39ccc6459a91489fbf5e34d4b556e6bfd20a53a0c8104d17ee84e7ab34334f ;;
  aarch64) sha=629b9568a047bffa15ae7ea15544cdbcd2ac63ea136af71777de39fc68dd5598 ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac
if [[ -x runtime/bin/ruby && $(runtime/bin/ruby --disable-gems -e 'print RUBY_VERSION') == "$version" ]]; then exit 0; fi
tmp=$(mktemp -d .ruby-XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 2 -H 'Authorization: Bearer QQ==' \
  "https://ghcr.io/v2/homebrew/core/portable-ruby/blobs/sha256:$sha" -o "$tmp/ruby.tar.gz"
echo "$sha  $tmp/ruby.tar.gz" | sha256sum -c -
tar -xzf "$tmp/ruby.tar.gz" -C "$tmp"
ruby="$tmp/portable-ruby/$version"
"$ruby/bin/ruby" --disable-gems -rjson -roptparse -rtempfile -e ''
if [[ -d runtime ]]; then mv runtime "$tmp/old"; fi
mv "$ruby" runtime
