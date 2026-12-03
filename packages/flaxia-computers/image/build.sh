#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Build the portable Flaxia Computers aarch64 image.
#
# The base is NextraOS (Debian 13 trixie aarch64, GPL-2.0-or-later), staged
# into unkernel's guest/distro as `flaxia-computers`; this script only adds
# the X.Org/Xfce packages and the `flaxia-computers` distro name. NextraOS and
# unkernel are separate projects and keep their own licenses.
#
#   npm run build:computers-image
#   UNKERNEL_DIR=../unkernel NEXTRAOS_DIR=../nextraos \
#     FLAXIA_COMPUTERS_OUT=/tmp/computers bash packages/flaxia-computers/image/build.sh
#
# Output: ${FLAXIA_COMPUTERS_OUT:-public/computers}/flaxia-computers.erofs
#         .../distros.json
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
cache="${FLAXIA_COMPUTERS_CACHE_DIR:-$root/.cache/flaxia-computers}"
out="${FLAXIA_COMPUTERS_OUT:-$root/public/computers}"
name="flaxia-computers"

UNKERNEL_REPO="${UNKERNEL_REPO:-https://github.com/TeamFlaxia/unkernel}"
UNKERNEL_REF="${UNKERNEL_REF:-v0.3.0-flaxia.1}"
NEXTRAOS_REPO="${NEXTRAOS_REPO:-https://github.com/TeamFlaxia/nextraos}"
# NextraOS has no release tag yet; pin the commit the Flaxia Computers image
# was cut from. Override with NEXTRAOS_REF when intentionally rolling forward.
NEXTRAOS_REF="${NEXTRAOS_REF:-f5eb5979b97536ae84787da431d2862c88a66401}"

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
nextraos="${NEXTRAOS_DIR:-$cache/nextraos}"

if [ -z "${UNKERNEL_DIR:-}" ]; then
	clone_ref "$UNKERNEL_REPO" "$UNKERNEL_REF" "$unkernel"
fi
if [ -z "${NEXTRAOS_DIR:-}" ]; then
	clone_ref "$NEXTRAOS_REPO" "$NEXTRAOS_REF" "$nextraos"
fi

[ -f "$unkernel/guest/build.sh" ] || { echo "build: $unkernel is not an unkernel checkout" >&2; exit 1; }
[ -f "$nextraos/distro/build.sh" ] || { echo "build: $nextraos is not a NextraOS checkout" >&2; exit 1; }

echo "Flaxia Computers: staging NextraOS as $name" >&2
rm -rf "$unkernel/guest/distro/$name"
cp -r "$nextraos/distro" "$unkernel/guest/distro/$name"

# NextraOS hardcodes its distro name. Rename it in the copied build script,
# and add the X.Org/Xfce packages. The packages are explicit (not the xfce4
# metapackage) to match unkernel's Xfce app and avoid the PulseAudio panel
# plugin.
python3 - "$unkernel/guest/distro/$name/build.sh" <<'PY'
import pathlib
import re
import sys

path = pathlib.Path(sys.argv[1])
text = path.read_text()
text = text.replace("nextra", "flaxia-computers")
# NextraOS's apt-cache check reads the generated image by its old name.
text = text.replace("debian.$fmt", "flaxia-computers.$fmt")

extra = " ".join(
    [
        "xserver-xorg",
        "xserver-xorg-core",
        "xserver-xorg-video-fbdev",
        "xserver-xorg-input-evdev",
        "xinit",
        "xauth",
        "x11-xserver-utils",
        "dbus-x11",
        "desktop-file-utils",
        "shared-mime-info",
        "hicolor-icon-theme",
        "adwaita-icon-theme",
        "libgl1-mesa-dri",
        "libglx-mesa0",
        "xfce4-session",
        "xfwm4",
        "xfce4-panel",
        "xfdesktop4",
        "xfce4-settings",
        "xfce4-terminal",
        "thunar",
        "librsvg2-common",
        "fonts-dejavu-core",
    ]
)

def add_packages(match: re.Match[str]) -> str:
    return f'DEBIAN_PACKAGES="{match.group(1)} {extra}"'

text, count = re.subn(r'^DEBIAN_PACKAGES="(.*)"$', add_packages, text, count=1, flags=re.M)
if count != 1:
    raise SystemExit("build: DEBIAN_PACKAGES line not found in NextraOS build.sh")
if "xfce4-session" not in text:
    raise SystemExit("build: Xfce packages were not added")
path.write_text(text)
PY

mkdir -p "$out"
echo "Flaxia Computers: building $name.erofs (this downloads Debian packages)" >&2
(
	cd "$unkernel"
	if command -v pnpm >/dev/null; then
		pnpm install --ignore-scripts >/dev/null 2>&1 || true
	fi
	bash kernel/build.sh base
	KW_DISTRO_OUT="$out" bash guest/build.sh distro "$name"
)

[ -f "$out/$name.erofs" ] || { echo "build: $out/$name.erofs was not produced" >&2; exit 1; }
echo "Flaxia Computers built: $out/$name.erofs" >&2
