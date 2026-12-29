#!/usr/bin/env bash
# Puts whatever is in out/ on the Releases page. Run by release.yml.
set -euo pipefail
version=$(tr -d '[:space:]' < VERSION)
notes=$(mktemp)
cat .github/release-notes.md > "$notes"

for kind in apk exe; do
  if [ -z "$(find out -name "*.$kind")" ]; then
    echo "There is no .$kind, so nothing is published."
    exit 1
  fi
done
if [ ! -f passed/windows.txt ]; then
  printf '\n**The Windows app is a preview.** It installs, opens and floats, and the microphone works, but its automatic test for hearing other programs did not pass. The test machine has no sound card, so treat PC audio as untested.\n' >> "$notes"
fi
(cd out && sha256sum * > SHA256.txt)

if [ -n "${DRY_RUN:-}" ]; then
  echo "v$version"; ls out; tail -5 "$notes"
  exit
fi
gh release create "v$version" out/* --target "$GITHUB_SHA" --title "Fala $version" --notes-file "$notes"
