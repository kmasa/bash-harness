#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
version=4.0.10
# On Windows keep the Linux runtime (including symlinks) off the mounted Windows drive.
if [[ ${1:-} == --wsl ]]; then
  mkdir -p "$HOME/.cache/bash-harness/$version"
  cd "$HOME/.cache/bash-harness/$version"
fi
# Homebrew/brew: Library/Homebrew/vendor/portable-ruby-{x86_64,arm64}-{linux,darwin}
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) sha=de39ccc6459a91489fbf5e34d4b556e6bfd20a53a0c8104d17ee84e7ab34334f ;;
  Linux-aarch64) sha=629b9568a047bffa15ae7ea15544cdbcd2ac63ea136af71777de39fc68dd5598 ;;
  Darwin-arm64) sha=832729e175b3c0864c8417ebc2bdcf1509e3856a08bd866c8bb0de806da6964e ;;
  Darwin-x86_64) sha=c4f59d993944de5b080720477b9608eab8cf0ecace745d2058de5c1924c3037e ;;
  *) echo "Unsupported platform: $(uname -sm)" >&2; exit 1 ;;
esac
if [[ -x runtime/bin/ruby && $(runtime/bin/ruby --disable-gems -e 'print RUBY_VERSION') == "$version" ]]; then exit 0; fi
tmp=$(mktemp -d .ruby-XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 2 -H 'Authorization: Bearer QQ==' \
  "https://ghcr.io/v2/homebrew/core/portable-ruby/blobs/sha256:$sha" -o "$tmp/ruby.tar.gz"
if [[ $(uname -s) == Darwin ]]; then
  echo "$sha  $tmp/ruby.tar.gz" | shasum -a 256 -c -
else
  echo "$sha  $tmp/ruby.tar.gz" | sha256sum -c -
fi
tar -xzf "$tmp/ruby.tar.gz" -C "$tmp"
ruby="$tmp/portable-ruby/$version"
"$ruby/bin/ruby" --disable-gems -rjson -roptparse -rtempfile -e ''
if [[ -d runtime ]]; then mv runtime "$tmp/old"; fi
mv "$ruby" runtime
