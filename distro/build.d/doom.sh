# DOOM: id's engine (doomgeneric), our video, sound and music, the shareware episode
D=build/dl/doom; O=build/doom; mkdir -p $O/inc
if [ ! -e $O/doom ] || [ -n "$(find distro/src/doom -newer $O/doom)" ]; then
  cp $D/src/*.h distro/src/doom/SDL_mixer.h $O/inc/
  python3 -I distro/src/doom/doomkeys_fix.py $D/src/doomkeys.h $O/keys.h
  L=$(sed -n 's/^SRC_DOOM = //p' $D/Makefile | tr ' ' '\n' | sed 's/\.o$//' | grep -v doomgeneric_xlib)
  F="-DNORMALUNIX -DLINUX -D_DEFAULT_SOURCE -DFEATURE_SOUND -DDOOMGENERIC_RESX=320 -DDOOMGENERIC_RESY=200 -I$O/inc -w -std=gnu99 -fwrapv"
  for f in $L; do echo "$D/src/$f.c"; done | xargs -P 8 -I{} sh -c 'tools/mcc '"$F"' -c {} -o '$O'/$(basename {} .c).o'
  mkdir -p $O/vinc; cp $O/inc/*.h $O/vinc/; cp $O/keys.h $O/vinc/doomkeys.h
  tools/mcc $F -I$O/vinc -iquote $O/vinc -c distro/src/doom/vesper_video.c -o $O/vesper_video.o
  tools/mcc $F -O3 -ffast-math -c distro/src/doom/vesper_sound.c -o $O/vesper_sound.o
  tools/mcc $O/*.o -lasound -lm -o $O/doom
fi
mkdir -p $R/usr/games $R/usr/share/games/doom $R/usr/share/licenses/doom
cp $O/doom $R/usr/games/doom; cp $D/wad/usr/share/games/doom/doom1.wad $R/usr/share/games/doom/
cp $D/LICENSE $R/usr/share/licenses/doom/doomgeneric-GPL2; cp $D/wad/usr/share/doc/doom-wad-shareware/copyright $R/usr/share/licenses/doom/shareware-wad
