#!/usr/bin/env bash
# Build the public, self-updating Linux preview from build.sh's staged runtime.
# The dated side-by-side launcher remains a separate, non-updating artifact.
set -euo pipefail
package_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
stage="${1:-$package_dir/stage}"
dist="${2:-$package_dir/dist}"
version=$(cat "$stage/usr/lib/sparekin/VERSION")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+-preview\.[0-9]{8}\.[0-9]+$ ]] || {
  echo 'The public preview download needs a dated preview version.' >&2; exit 1;
}
for file in usr/bin/faravan usr/bin/sparekin usr/lib/sparekin/bin/sparekin usr/lib/sparekin/runtime/bin/node usr/lib/sparekin/sparekin-tray; do
  [ -x "$stage/$file" ] || { echo 'The staged download is missing an executable.' >&2; exit 1; }
done
mkdir -p "$dist"
work=$(mktemp -d "$dist/.linux-download.XXXXXX")
trap 'rm -rf "$work"' EXIT
# Only the runtime and relocatable commands belong in an extracted download.
# Package autostart files and the isolated preview launcher do not belong here.
mkdir -p "$work/usr/bin" "$work/usr/lib"
cp -a "$stage/usr/lib/sparekin" "$work/usr/lib/"
cp -a "$stage/usr/bin/faravan" "$stage/usr/bin/sparekin" "$work/usr/bin/"
printf 'tarball\n' > "$work/usr/lib/sparekin/.installed-via"
# Install-life identity matches Mac; it must not change with the release date.
cat > "$work/usr/lib/sparekin/channel.json" <<'CHANNEL'
{"id":"preview-20261028","name":"Faravan Preview 20261028","dataFolder":"Faravan Preview 20261028","bundleId":"com.sparekin.preview.20261028","helperBundleId":"com.sparekin.preview.20261028.notify","launchAgentLabel":"com.sparekin.preview.20261028.agent","linuxPrefix":"faravan-preview-20261028"}
CHANNEL
archive="$dist/faravan-linux-x64-$version.tar.gz"
# A root extraction keeps modes and owners, so the archive must not carry the builder's.
chmod -R go-w "$work/usr"
# Keep incomplete output private and retain the last complete artifact on failure.
# The staging directory is on the destination filesystem; rename publishes the
# completed archive without exposing partially written bytes.
tar -C "$work" --owner=0 --group=0 --numeric-owner -czf "$work/archive.tar.gz" usr
mv -T -- "$work/archive.tar.gz" "$archive"
printf 'built: %s\n' "$archive"
