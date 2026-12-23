# doomkeys.h and linux/input.h both define KEY_ENTER and friends: give DOOM's another name
import re, sys
s = open(sys.argv[1], encoding='latin1').read()
for n in ['ENTER', 'TAB', 'BACKSPACE', 'PAUSE', 'MINUS'] + ['F%d' % i for i in range(1, 13)]:
    s = re.sub(r'(#define\s+KEY_%s)(\s)' % n, r'\1_\2', s)
s += '\n#undef KEY_CAPSLOCK\n#undef KEY_NUMLOCK\n#undef KEY_HOME\n#undef KEY_END\n#undef KEY_DEL\n#undef KEY_INS\n'
open(sys.argv[2], 'w').write(s)
