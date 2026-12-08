# moonshine-web.exe: the browser play helper (see moonshine-web.cpp). Built by scripts/build-web.ps1 with
# MSYS2 UCRT64 into one static exe: our moonlight-common-c, libdatachannel and OpenSSL are all linked in.
cmake_minimum_required(VERSION 3.16)
project(moonshine-web LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

set(LIBDATACHANNEL_DIR "" CACHE PATH "libdatachannel source (vendor/libdatachannel)")
set(COMMON_C_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../upstream/moonlight-qt/moonlight-common-c/moonlight-common-c")

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(OPENSSL_USE_STATIC_LIBS ON CACHE BOOL "" FORCE)
foreach(opt NO_EXAMPLES NO_TESTS NO_WEBSOCKET)
  set(${opt} ON CACHE BOOL "" FORCE)
endforeach()
set(NO_MEDIA OFF CACHE BOOL "" FORCE)
set(ENABLE_WARNINGS_AS_ERRORS OFF CACHE BOOL "" FORCE) # libsrtp trips -Werror=format on MinGW

add_subdirectory("${LIBDATACHANNEL_DIR}" libdatachannel EXCLUDE_FROM_ALL)
add_subdirectory("${COMMON_C_DIR}" moonlight-common-c EXCLUDE_FROM_ALL)

find_package(OpenSSL REQUIRED)

add_executable(moonshine-web moonshine-web.cpp)
target_include_directories(moonshine-web PRIVATE "${LIBDATACHANNEL_DIR}/deps/json/include")
target_link_libraries(moonshine-web PRIVATE
  LibDataChannel::LibDataChannelStatic moonlight-common-c OpenSSL::SSL OpenSSL::Crypto
  ws2_32 iphlpapi bcrypt crypt32 winmm)
# No MinGW runtime DLLs to ship: everything in the exe.
target_link_options(moonshine-web PRIVATE -static -static-libgcc -static-libstdc++)
