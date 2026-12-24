# what programs have to say, by way of D-Bus
D=build/dbus/usr; $CC -I$D/include/dbus-1.0 -I$D/lib/dbus-1.0/include distro/src/notify.c -L$D/lib -ldbus-1 -o $R/usr/lib/vesper/notify
