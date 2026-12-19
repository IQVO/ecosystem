#!/usr/bin/env bash
# Fails when two tracked paths differ only by case. On a case-insensitive checkout (macOS default, Windows) the two
# files are the same file: git shows one of them as modified forever and a commit can silently flip its content.
# The EventCatalog generator leaves such pairs behind when a message id changes case (examples/Foo.json + foo.json).
set -euo pipefail
dups=$(git ls-files | awk '{k=tolower($0); n[k]=n[k] "\n  " $0; c[k]++} END{for(k in c) if(c[k]>1) printf "%s\n", n[k]}')
if [ -n "$dups" ]; then
  echo "case-collisions: tracked paths that differ only by case:$dups" >&2
  echo "FIX: git rm the stale one (the generator's current name is the lower-camel one) and commit." >&2
  exit 1
fi
echo "case-collisions: no tracked paths differ only by case"
