#!/bin/sh
# mksq.sh DIR OUT [zstd level]
cd "$(dirname "$0")/.."; rm -f "$2"
exec tools/hostrun mksquashfs "$1" "$2" -comp zstd -Xcompression-level ${3:-3} -b ${BS:-131072} -all-root -quiet -no-progress
