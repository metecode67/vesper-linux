#!/usr/bin/env python3
"""python3 tune.py: a tune for the speaker, made of nothing but numbers"""
import math, struct, subprocess
RATE = 22050
song = [(69, 2), (72, 2), (76, 2), (81, 4), (79, 2), (76, 2), (72, 2), (74, 4), (76, 2), (72, 2), (69, 6)]
p = subprocess.Popen(['aplay', '-q', '-t', 'raw', '-f', 'S16_LE', '-r', str(RATE), '-c', '1'], stdin=subprocess.PIPE)
for note, length in song:
    f, n = 440 * 2 ** ((note - 69) / 12), int(RATE * length * 0.11)
    step = 2 * math.pi * f / RATE
    p.stdin.write(b''.join(struct.pack('<h', int(9000 * math.exp(-3 * i / n) * (math.sin(i * step) + 0.35 * math.sin(2 * i * step)))) for i in range(n)))
p.stdin.close(); p.wait()
