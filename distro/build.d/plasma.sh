mkdir -p $R/usr/lib/vesper; $CC -Wno-parentheses -ffast-math distro/src/plasma.c -lm -o $R/usr/lib/vesper/plasma
printf '#!/bin/sh\nexec onscreen /usr/lib/vesper/plasma\n' > $R/usr/bin/plasma; chmod 755 $R/usr/bin/plasma
