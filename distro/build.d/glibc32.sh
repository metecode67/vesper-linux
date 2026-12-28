# the C library for 32-bit programs, with libstdc++ and zlib.  It is where Debian has it; what else such a program needs can go there, too.
# (tools/again.sh does without if it could not be fetched)
if [ -d build/glibc32 ]; then
  L=$R/lib/i386-linux-gnu; mkdir -p $L $R/usr/share/licenses/debian; cp -a build/glibc32/*.so* $L/
  rm -f $L/{libc_malloc_debug*,libnss_hesiod*,libnss_compat*,libpcprofile*,libmemusage*,libthread_db*,libBrokenLocale*,libnsl*}
  cp build/glibc32/licenses/zlib1g $R/usr/share/licenses/debian/ 2>/dev/null || :	# the others are the same as for 64 bits
  ln -sf i386-linux-gnu/ld-linux.so.2 $R/lib/ld-linux.so.2
else echo "no build/glibc32: 32-bit programs have to be static"; fi
