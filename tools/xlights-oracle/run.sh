#!/usr/bin/env bash
# Regenerates test/fixtures/xlights-oracle/<layout>.json from every
# test/fixtures/xlights-oracle/layouts/<layout>.xml, using xLights' own model
# code at the commit checked out in the xLights repository given.
#
#   tools/xlights-oracle/run.sh /path/to/xLights
#
# (or XLIGHTS_SRC=/path/to/xLights tools/xlights-oracle/run.sh)
#
# Needs git and Docker. The xLights repository is only read: its HEAD commit is
# exported with git archive, and its submodule commits are read with
# git ls-tree. Building xLights, and fetching the submodules and system
# packages it needs, happen inside the image xlwv-oracle:<commit>, which Docker
# keeps cached. The dump runs with no network, one throwaway container per
# layout.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
fixtures="$repo/test/fixtures/xlights-oracle"
xl="${1:-${XLIGHTS_SRC:-}}"
if [ -z "$xl" ]; then
    echo "usage: $0 /path/to/xLights (or set XLIGHTS_SRC)" >&2
    exit 2
fi

commit="$(git -C "$xl" rev-parse HEAD)"
if [ -n "$(git -C "$xl" status --porcelain --untracked-files=no)" ]; then
    echo "note: $xl has uncommitted changes; the oracle uses commit $commit as committed" >&2
fi

ctx="$(mktemp -d)"
trap 'rm -rf "$ctx"' EXIT

git -C "$xl" archive --format=tar -o "$ctx/xlights.tar" "$commit"
git -C "$xl" show "$commit:.gitmodules" > "$ctx/gitmodules"
# The submodules src-core's build reads (tests/unit/XLightsCoreLib.cmake);
# Catch2, pybind11 and macOS are not needed.
for path in dependencies/spdlog dependencies/pugixml dependencies/nanosvg \
    dependencies/liquidfun dependencies/midifile dependencies/volk \
    dependencies/Vulkan-Headers dependencies/VulkanMemoryAllocator \
    dependencies/mbedtls; do
    sha="$(git -C "$xl" ls-tree "$commit" "$path" | awk '{print $3}')"
    url="$(git config -f "$ctx/gitmodules" --get "submodule.$path.url")"
    if [ -z "$sha" ] || [ -z "$url" ]; then
        echo "$path: no submodule commit or URL at $commit" >&2
        exit 1
    fi
    echo "$path $url $sha" >> "$ctx/submodules.txt"
done
mkdir "$ctx/oracle"
cp "$here/CMakeLists.txt" "$here/dump.cpp" "$ctx/oracle/"

image="xlwv-oracle:${commit:0:12}"
docker build -t "$image" -f "$here/Dockerfile" "$ctx"

shopt -s nullglob
layouts=("$fixtures"/layouts/*.xml)
if [ ${#layouts[@]} -eq 0 ]; then
    echo "no layouts in $fixtures/layouts" >&2
    exit 1
fi
for xml in "${layouts[@]}"; do
    name="$(basename "$xml" .xml)"
    docker run --rm --network none -v "$fixtures/layouts:/layouts:ro" \
        "$image" "/layouts/$name.xml" "$commit" > "$fixtures/$name.json.tmp"
    mv "$fixtures/$name.json.tmp" "$fixtures/$name.json"
    echo "wrote test/fixtures/xlights-oracle/$name.json"
done
