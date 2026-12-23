$CC distro/src/vpkg.c -lcurl -llzma -lcrypto -lzstd -o $R/usr/bin/vpkg
cp build/packages.idx $R/usr/share/vesper/packages
