# The xLights oracle image: xLights' src-core at one commit, built as
# tests/unit builds it with -DXL_TEST_FULL_CORE=ON, plus the dump program.
# Built by run.sh, whose build context holds:
#   xlights.tar     git archive of the xLights commit (the paths the build reads)
#   submodules.txt  "<path> <url> <commit>" for each dependencies/ submodule needed
#   oracle/         CMakeLists.txt and dump.cpp from this folder
# Everything here, xLights' build and the fetches it needs, runs in the
# container only. Layers go from slowest-changing to fastest, so an edit to
# dump.cpp rebuilds the dump and not the core.
FROM ubuntu:24.04

ARG DEBIAN_FRONTEND=noninteractive
# The dev packages tests/unit/XLightsCoreLib.cmake lists for Debian/Ubuntu.
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential cmake ninja-build pkg-config git ca-certificates curl \
        glslc glslang-dev spirv-tools \
        libcurl4-openssl-dev libavcodec-dev libavformat-dev libavutil-dev \
        libavfilter-dev libswscale-dev libswresample-dev libzstd-dev \
        libminizip-dev libsdl2-dev libgl-dev libegl-dev libglu1-mesa-dev \
        libxrandr-dev libx11-dev libfontconfig-dev libxlsxwriter-dev \
        liblua5.4-dev zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*

# ISPC from its own release: Ubuntu 24.04's 1.22 has no fmod, which the
# effect kernels call. The download is the aarch64 build, so the image is
# linux/arm64 only; run.sh asks for that platform on build and run, so an
# x86_64 host emulates it or stops at once rather than failing in CMake.
ARG ISPC_VERSION=1.32.0
ARG ISPC_SHA256=ddb892a25ffb2f212a63c59540262556e50cc72b1b0c89bed7735d66da69626d
RUN set -eu; \
    curl -fsSL -o /tmp/ispc.tgz "https://github.com/ispc/ispc/releases/download/v${ISPC_VERSION}/ispc-v${ISPC_VERSION}-linux.aarch64.tar.gz"; \
    echo "${ISPC_SHA256}  /tmp/ispc.tgz" | sha256sum -c -; \
    tar xzf /tmp/ispc.tgz -C /opt; \
    ln -s "/opt/ispc-v${ISPC_VERSION}-linux.aarch64/bin/ispc" /usr/local/bin/ispc; \
    rm /tmp/ispc.tgz

# Each submodule at the commit the xLights checkout records for it.
COPY submodules.txt /tmp/submodules.txt
RUN set -eu; \
    while read -r path url sha; do \
        [ -n "$path" ] || continue; \
        git init -q "/deps/$path"; \
        git -C "/deps/$path" fetch -q --depth 1 "$url" "$sha"; \
        git -C "/deps/$path" checkout -q FETCH_HEAD; \
        git -C "/deps/$path" submodule update -q --init --recursive --depth 1; \
        rm -rf "/deps/$path/.git"; \
    done < /tmp/submodules.txt

ADD xlights.tar /xlights/
RUN cp -a /deps/. /xlights/

# The core, configured with a stand-in dump.cpp so this layer does not depend on it.
COPY oracle/CMakeLists.txt /oracle/CMakeLists.txt
RUN touch /oracle/dump.cpp \
    && cmake -S /oracle -B /build -G Ninja \
        -DCMAKE_BUILD_TYPE=Release \
        -DXL_REPO_ROOT=/xlights \
        -DCMAKE_ISPC_COMPILER=/usr/local/bin/ispc \
    && cmake --build /build --target xlights_core

COPY oracle/dump.cpp /oracle/dump.cpp
RUN touch /oracle/dump.cpp \
    && cmake --build /build --target xlights_oracle_dump \
    && cp /build/xlights_oracle_dump /usr/local/bin/xlights_oracle_dump

ENTRYPOINT ["/usr/local/bin/xlights_oracle_dump"]
