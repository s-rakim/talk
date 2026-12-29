#!/usr/bin/env bash
# Puts whatever is in out/ on the Releases page. Run by release.yml.
set -euo pipefail
version=$(tr -d '[:space:]' < VERSION)
notes=$(mktemp)
cat .github/release-notes.md > "$notes"

apps=$(find out -name '*.apk' -o -name '*.exe')
if [ -z "$apps" ]; then
  echo "There is nothing to publish."
  exit 1
fi
if ! grep -q '\.apk$' <<< "$apps"; then
  printf '\n**Not included:** the Android app. Its tests did not pass for this version.\n' >> "$notes"
fi
if grep -q '\.exe$' <<< "$apps" && [ ! -f passed/windows.txt ]; then
  printf '\n**The Windows app is a preview.** It installs, opens and floats, and the microphone works, but its automatic test for hearing other programs did not pass. The test machine has no sound card, so treat PC audio as untested.\n' >> "$notes"
fi
(cd out && sha256sum * > SHA256.txt)

if [ -n "${DRY_RUN:-}" ]; then
  echo "v$version"; ls out; tail -5 "$notes"
  exit
fi
gh release create "v$version" out/* --target "$GITHUB_SHA" --title "Fala $version" --notes-file "$notes"
