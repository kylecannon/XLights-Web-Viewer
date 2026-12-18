#!/usr/bin/env bash
# Regenerates test/fixtures/xlights-oracle/<layout>.json from every
# test/fixtures/xlights-oracle/layouts/<layout>.xml, using xLights' own model
# code at the commit tools/xlights-oracle/XLIGHTS_COMMIT pins.
#
#   tools/xlights-oracle/run.sh /path/to/xLights          build from the pin
#   tools/xlights-oracle/run.sh /path/to/xLights --bump   move the pin to HEAD
#
# (or XLIGHTS_SRC=/path/to/xLights tools/xlights-oracle/run.sh)
#
# The checkout only has to hold the pinned commit; what it has checked out does
# not matter. A layout with test/fixtures/xlights-oracle/networks/<layout>.xml
# loads that file as its xlights_networks.xml. A <layout>.json with no
# layouts/<layout>.xml is deleted. caps/controller-caps.json is the capabilities
# of every controller in xLights' resources/controllers (the dump's --caps).
# test/fixtures/xlights-oracle/images/ is
# mounted at /images, so a layout can name a picture (a DMX servo's) as
# /images/<file>.
#
# Needs git and Docker. The xLights repository is only read, through commit
# objects: git archive exports the commit, git ls-tree reads its submodule
# commits, and nothing reads or refreshes its index. Building xLights, and
# fetching the submodules and system packages it needs, happen inside the
# linux/arm64 image xlwv-oracle:<commit>-<sources>, which Docker keeps cached.
# <commit> is the first 12 hex digits of the xLights commit and <sources> the
# first 12 of a sha256 over the files of this folder that go into the image
# (Dockerfile, CMakeLists.txt, dump.cpp), so two checkouts with different
# dump sources never build into, or run, each other's image. The same hash goes
# into every JSON as "dumpSources" (the dump reads it from XLWV_DUMP_SOURCES),
# and test/xlights-oracle.test.ts recomputes it, so a fixture that a different
# dump wrote fails the test.
# XLWV_ORACLE_IMAGE names another repository than xlwv-oracle. The dump runs
# with no network, one throwaway container per layout.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
fixtures="$repo/test/fixtures/xlights-oracle"
pinfile="$here/XLIGHTS_COMMIT"
platform="linux/arm64"

xl="${XLIGHTS_SRC:-}"
bump=0
for arg in "$@"; do
    case "$arg" in
        --bump) bump=1 ;;
        -*) echo "unknown option $arg" >&2; exit 2 ;;
        *) xl="$arg" ;;
    esac
done
if [ -z "$xl" ]; then
    echo "usage: $0 /path/to/xLights [--bump] (or set XLIGHTS_SRC)" >&2
    exit 2
fi

if [ "$bump" -eq 1 ]; then
    commit="$(git -C "$xl" rev-parse HEAD)"
    if [ -n "$(git --no-optional-locks -C "$xl" status --porcelain --untracked-files=no)" ]; then
        echo "note: $xl has uncommitted changes; the oracle uses commit $commit as committed" >&2
    fi
    echo "$commit" > "$pinfile"
    echo "pinned xLights $commit in tools/xlights-oracle/XLIGHTS_COMMIT"
else
    commit="$(tr -d '[:space:]' < "$pinfile")"
fi
if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then
    echo "$pinfile: \"$commit\" is not a full commit id" >&2
    exit 1
fi
if ! git -C "$xl" cat-file -e "$commit^{commit}" 2>/dev/null; then
    echo "$xl does not have the pinned commit $commit; fetch it there, or move the pin with --bump" >&2
    exit 1
fi

sha256() {
    if command -v sha256sum > /dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | awk '{print $1}'
}

ctx="$(mktemp -d)"
trap 'rm -rf "$ctx"' EXIT

git -C "$xl" archive --format=tar -o "$ctx/xlights.tar" "$commit"
git -C "$xl" show "$commit:.gitmodules" > "$ctx/gitmodules"
# Every submodule under dependencies/ but the two src-core's build does not
# read (tests/unit/XLightsCoreLib.cmake): Catch2 builds the unit tests and
# pybind11 the Python bindings. A submodule xLights adds later is fetched
# without editing this list.
: > "$ctx/submodules.txt"
while read -r _ type sha path; do
    [ "$type" = commit ] || continue
    case "$path" in
        dependencies/Catch2 | dependencies/pybind11) continue ;;
    esac
    url="$(git config -f "$ctx/gitmodules" --get "submodule.$path.url" || true)"
    if [ -z "$url" ]; then
        echo "$path: no submodule URL in .gitmodules at $commit" >&2
        exit 1
    fi
    echo "$path $url $sha" >> "$ctx/submodules.txt"
done < <(git -C "$xl" ls-tree "$commit" dependencies/)
mkdir "$ctx/oracle"
cp "$here/CMakeLists.txt" "$here/dump.cpp" "$ctx/oracle/"

# The tag names what the image holds: the xLights commit and the oracle's own
# sources, each file's hash and name in a fixed order.
sources="$(for file in Dockerfile CMakeLists.txt dump.cpp; do
    echo "$(sha256 "$here/$file") $file"
done | sha256 - | cut -c1-12)"
image="${XLWV_ORACLE_IMAGE:-xlwv-oracle}:${commit:0:12}-$sources"
echo "image $image"
docker build --platform "$platform" -t "$image" -f "$here/Dockerfile" "$ctx"

shopt -s nullglob
layouts=("$fixtures"/layouts/*.xml)
if [ ${#layouts[@]} -eq 0 ]; then
    echo "no layouts in $fixtures/layouts" >&2
    exit 1
fi
for xml in "${layouts[@]}"; do
    name="$(basename "$xml" .xml)"
    net="$fixtures/networks/$name.xml"
    args=("/layouts/$name.xml" "$commit" "$(sha256 "$xml")")
    mounts=(-v "$fixtures/layouts:/layouts:ro")
    if [ -d "$fixtures/images" ]; then
        mounts+=(-v "$fixtures/images:/images:ro")
    fi
    if [ -f "$net" ]; then
        args+=("$(sha256 "$net")" /show)
        mounts+=(-v "$net:/show/xlights_networks.xml:ro")
    fi
    docker run --rm --platform "$platform" --network none -e "XLWV_DUMP_SOURCES=$sources" "${mounts[@]}" \
        "$image" "${args[@]}" > "$fixtures/$name.json.tmp"
    mv "$fixtures/$name.json.tmp" "$fixtures/$name.json"
    echo "wrote test/fixtures/xlights-oracle/$name.json"
done
mkdir -p "$fixtures/caps"
docker run --rm --platform "$platform" --network none -e "XLWV_DUMP_SOURCES=$sources" \
    "$image" --caps "$commit" > "$fixtures/caps/controller-caps.json.tmp"
mv "$fixtures/caps/controller-caps.json.tmp" "$fixtures/caps/controller-caps.json"
echo "wrote test/fixtures/xlights-oracle/caps/controller-caps.json"
for json in "$fixtures"/*.json; do
    name="$(basename "$json" .json)"
    if [ ! -f "$fixtures/layouts/$name.xml" ]; then
        rm "$json"
        echo "deleted test/fixtures/xlights-oracle/$name.json (no layouts/$name.xml)"
    fi
done
