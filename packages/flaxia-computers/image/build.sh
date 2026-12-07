#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Build the portable Flaxia Computers image.
#
# The image is unkernel's stock Debian 13 (trixie) aarch64 distro: no Xfce and
# no X server, because the desktop is unkernel's own Wayland compositor
# (wland) with apps as windows in the page. The distro carries the kw layer
# (kwtty for terminals, the wlandr relay, the kwvk ICD) and a pinned wlandr
# release. Underlying projects keep their own licenses.
#
# Requirements: Node.js >= 24 and Zig 0.16 (`ZIG=`), as unkernel's setup.sh
# checks. The first run downloads the Debian tarball and packages, wlandr and
# builds unkernel's base bundle; it needs network.
#
#   npm run build:computers-image
#   UNKERNEL_DIR=../unkernel ZIG=/path/to/zig \
#     bash packages/flaxia-computers/image/build.sh
#
# Output: ${FLAXIA_COMPUTERS_OUT:-public/computers}/debian.erofs
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
cache="${FLAXIA_COMPUTERS_CACHE_DIR:-$root/.cache/flaxia-computers}"
out="${FLAXIA_COMPUTERS_OUT:-$root/public/computers}"
distro="debian"

UNKERNEL_REPO="${UNKERNEL_REPO:-https://github.com/TeamFlaxia/unkernel}"
# Keep this in step with the `unkernel` dependency in package.json.
UNKERNEL_REF="${UNKERNEL_REF:-v0.3.0-flaxia.1}"

clone_ref() {
	local repo="$1" ref="$2" dir="$3"
	if [ ! -d "$dir/.git" ]; then
		mkdir -p "$(dirname "$dir")"
		git clone --filter=blob:none "$repo" "$dir"
	fi
	git -C "$dir" fetch --tags --force origin
	git -C "$dir" checkout --detach "$ref"
}

unkernel="${UNKERNEL_DIR:-$cache/unkernel}"
if [ -z "${UNKERNEL_DIR:-}" ]; then
	clone_ref "$UNKERNEL_REPO" "$UNKERNEL_REF" "$unkernel"
fi

[ -f "$unkernel/guest/build.sh" ] || { echo "build: $unkernel is not an unkernel checkout" >&2; exit 1; }
[ -f "$unkernel/guest/distro/$distro/build.sh" ] || { echo "build: unkernel has no $distro distro" >&2; exit 1; }

# The distro build stages its rootfs next to its output, so keep that in the
# cache and copy only the image into public/.
build_out="$cache/distro"
mkdir -p "$out" "$build_out"
echo "Flaxia Computers: building $distro.erofs (Debian packages, wlandr; needs Node >= 24 and Zig 0.16)" >&2
(
	cd "$unkernel"
	if command -v pnpm >/dev/null; then
		pnpm install --ignore-scripts >/dev/null 2>&1 || true
	fi
	bash kernel/build.sh base
	KW_DISTRO_OUT="$build_out" bash guest/build.sh distro "$distro"
)

[ -f "$build_out/$distro.erofs" ] || { echo "build: $build_out/$distro.erofs was not produced" >&2; exit 1; }
cp "$build_out/$distro.erofs" "$out/$distro.erofs"
echo "Flaxia Computers built: $out/$distro.erofs" >&2
