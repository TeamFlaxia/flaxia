#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Build the portable Flaxia Theia Alpine image.
#
# The image is unkernel's Alpine aarch64 distro. It carries the kw layer
# (kwtty for terminals, the guest tools) and boots under the unkernel SDK.
# Underlying projects keep their own licenses.
#
# Requirements: Node.js >= 24 and Zig 0.16 (`ZIG=`), plus the native build
# tools listed in unkernel's guest/README (no local kernel build is needed:
# the pinned tag ships its bundled kernel in dist/unkernel.wasm). The first
# run downloads Alpine packages; it needs network.
#
#   npm run build:theia-image
#   UNKERNEL_DIR=../unkernel ZIG=/path/to/zig \
#     bash packages/flaxia-theia/image/build.sh
#
# Output: ${FLAXIA_THEIA_OUT:-public/theia}/alpine.erofs
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
cache="${FLAXIA_THEIA_CACHE_DIR:-$root/.cache/flaxia-theia}"
out="${FLAXIA_THEIA_OUT:-$root/public/theia}"
distro="alpine"

UNKERNEL_REPO="${UNKERNEL_REPO:-https://github.com/TeamFlaxia/unkernel}"
# Keep this in step with the `unkernel` dependency in package.json.
UNKERNEL_REF="${UNKERNEL_REF:-v0.3.0-261208-5116922}"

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
echo "Flaxia Theia: building $distro.erofs (Alpine packages; needs Node >= 24 and Zig 0.16)" >&2
(
	cd "$unkernel"
	if command -v pnpm >/dev/null; then
		pnpm install --ignore-scripts >/dev/null 2>&1 || true
	fi
	# The tagged unkernel checkout ships its bundled kernel (dist/unkernel.wasm).
	# The Alpine distro build only needs that bundle (for vm-run and the image
	# layout), not a locally compiled kernel, so stage it as the base bundle.
	bundle="$unkernel/vendor/build/bundle/unkernel.wasm"
	[ -f "$unkernel/dist/unkernel.wasm" ] || {
		echo "build: $unkernel/dist/unkernel.wasm is missing (unexpected unkernel ref)" >&2
		exit 1
	}
	mkdir -p "$(dirname "$bundle")"
	cp "$unkernel/dist/unkernel.wasm" "$bundle"
	KW_DISTRO_OUT="$build_out" bash guest/build.sh distro "$distro"
)

[ -f "$build_out/$distro.erofs" ] || { echo "build: $build_out/$distro.erofs was not produced" >&2; exit 1; }
cp "$build_out/$distro.erofs" "$out/$distro.erofs"
echo "Flaxia Theia built: $out/$distro.erofs" >&2
