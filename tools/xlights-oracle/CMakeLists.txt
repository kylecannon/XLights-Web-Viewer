# The oracle: one program linked against xLights' own src-core, built the way
# xLights' tests/unit builds it with -DXL_TEST_FULL_CORE=ON
# (tests/unit/XLightsCoreLib.cmake defines the xlights_core static library).
# Only xlights_core and the dump are built; Catch2 and the unit tests are not.
#
# Configured inside the container by the Dockerfile, with XL_REPO_ROOT pointing
# at the xLights sources there.
cmake_minimum_required(VERSION 3.20)
project(xlights-oracle CXX C)

if(NOT XL_REPO_ROOT)
    message(FATAL_ERROR "set -DXL_REPO_ROOT to the xLights source tree")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS ON)

include(${XL_REPO_ROOT}/tests/unit/XLightsCoreLib.cmake)

# GLFunctionPointers.cpp defines the GL entry points the UI layer would, as the
# unit test executable adds it on Linux (tests/unit/CMakeLists.txt).
add_executable(xlights_oracle_dump
    ${CMAKE_CURRENT_LIST_DIR}/dump.cpp
    ${XL_REPO_ROOT}/tests/unit/support/GLFunctionPointers.cpp)
target_link_libraries(xlights_oracle_dump PRIVATE xlights_core)
