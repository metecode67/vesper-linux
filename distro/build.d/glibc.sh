# programs from other distributions expect glibc here; it does not get in the way of musl
mkdir -p $R/lib64 $R/lib/x86_64-linux-gnu $R/usr/share/licenses/debian
cp -a build/glibc/*.so* $R/lib/x86_64-linux-gnu/; cp build/glibc/licenses/* $R/usr/share/licenses/debian/
rm -f $R/lib/x86_64-linux-gnu/{libc_malloc_debug*,libnss_hesiod*,libnss_compat*,libpcprofile*,libmemusage*,libthread_db*,libBrokenLocale*,libnsl*}
ln -sf /lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 $R/lib64/ld-linux-x86-64.so.2
