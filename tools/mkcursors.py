#!/usr/bin/env python3
"""mkcursors.py DIR: an Xcursor theme whose pictures only say which shape is meant.

The browser draws the pointer (see send_pointer() in distro/src/dusk.c)."""
import os, struct, sys

SHAPES = {
    'default': 'left_ptr arrow top_left_arrow default X_cursor draft_large draft_small right_ptr center_ptr',
    'text': 'xterm text ibeam',
    'vertical-text': 'vertical-text',
    'pointer': 'hand1 hand2 pointer pointing_hand hand e29285e634086352946a0e7090d73106 9d800788f1b08800ae810202380a0822',
    'wait': 'watch wait clock',
    'progress': 'left_ptr_watch progress half-busy 3ecb610c1bf2410f44200f48c40d3599 08e8e1c95fe2fc01f976f1e063a24ccd',
    'crosshair': 'crosshair cross tcross cross_reverse diamond_cross target dotbox dot draped_box',
    'help': 'question_arrow help whats_this left_ptr_help d9ce0ab605698f320427677b458ad60b 5c6cd98b3f3ebcb1f9c7f1c204630408',
    'move': 'fleur move size_all 4498f0e0c1937ffe01fd06f973665830 9081237383d90e509aa00f00170e968f',
    'all-scroll': 'all-scroll',
    'grab': 'grab openhand', 'grabbing': 'grabbing closedhand dnd-move',
    'not-allowed': 'not-allowed crossed_circle forbidden circle pirate 03b6e0fcb3499374a867c041f52298f0',
    'no-drop': 'no-drop dnd-none dnd-no-drop',
    'copy': 'copy dnd-copy 1081e37283d90000800003c07f3ef6bf 6407b0e94181790501fd1e167b474872 b66166c04f8c3109214a4fbd64a50fc8',
    'alias': 'alias link dnd-link 3085a0e285430894940527032f8b26df 640fb0e74195791501fd1ed57b41487f a2a266d0498c3104214a47bd64ab0fc8',
    'cell': 'cell plus', 'context-menu': 'context-menu',
    'zoom-in': 'zoom-in zoom_in', 'zoom-out': 'zoom-out zoom_out',
    'ew-resize': 'ew-resize sb_h_double_arrow h_double_arrow size_hor 028006030e0e7ebffc7f7070c0600140',
    'ns-resize': 'ns-resize sb_v_double_arrow v_double_arrow size_ver double_arrow 00008160000006810000408080010102',
    'nwse-resize': 'nwse-resize fd_double_arrow size_fdiag c7088f0f3e6c8088236ef8e1e3e70000',
    'nesw-resize': 'nesw-resize bd_double_arrow size_bdiag fcf1c3c7cd4491d801f1e1c78f100000',
    'col-resize': 'col-resize split_h 14fef782d02440884392942c11205230', 'row-resize': 'row-resize split_v 2870a09082c103050810ffdffffe0204',
    'n-resize': 'n-resize top_side', 's-resize': 's-resize bottom_side', 'e-resize': 'e-resize right_side', 'w-resize': 'w-resize left_side',
    'nw-resize': 'nw-resize top_left_corner ul_angle', 'ne-resize': 'ne-resize top_right_corner ur_angle',
    'sw-resize': 'sw-resize bottom_left_corner ll_angle', 'se-resize': 'se-resize bottom_right_corner lr_angle',
}
d = os.path.join(sys.argv[1], 'usr/share/icons')
os.makedirs(d + '/vesper/cursors', exist_ok=True)
os.makedirs(d + '/default', exist_ok=True)
open(d + '/default/index.theme', 'w').write('[Icon Theme]\nName=Default\nInherits=vesper\n')
open(d + '/vesper/index.theme', 'w').write('[Icon Theme]\nName=Vesper\nComment=Shapes for the pointer of the browser\nInherits=hicolor\n')
S = 24
for shape, names in SHAPES.items():
    px = [0x01765370, 0x01657221] + [0x01000000 | ord(c) for c in shape]
    px += [0] * (S * S - len(px))
    chunk = struct.pack('<9I', 36, 0xfffd0002, S, 1, S, S, 4, 4, 50) + struct.pack(f'<{S * S}I', *px)
    data = b'Xcur' + struct.pack('<3I', 16, 0x10000, 1) + struct.pack('<3I', 0xfffd0002, S, 28) + chunk
    first, *rest = names.split()
    open(f'{d}/vesper/cursors/{first}', 'wb').write(data)
    for n in rest + ([shape] if shape not in names.split() else []):
        if not os.path.lexists(f'{d}/vesper/cursors/{n}'):
            os.symlink(first, f'{d}/vesper/cursors/{n}')
