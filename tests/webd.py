#!/usr/bin/env python3
"""tests/webd.py ROOT: distro/src/webd.c on this computer, in a chroot of the unpacked image (build/root after tools/again.sh),
against small servers of this test: cookies and who gets them, redirects, ranges, WebSockets, and what must stay out of reach."""
import base64, hashlib, http.server, os, socket, struct, subprocess, sys, threading, time

bad = 0
def check(name, ok, more=''):
    global bad; bad += not ok; print('ok    ' if ok else 'FAILED', name, '' if ok else repr(more)[:300], flush=True)

seen = []
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass
    def frame(self, op, data, fin=True):
        n = len(data); self.wfile.write(bytes([op | (128 if fin else 0)]) + (bytes([n]) if n < 126 else b'\x7e' + struct.pack('>H', n) if n < 65536 else b'\x7f' + struct.pack('>Q', n)) + data)
    def do_GET(self):
        seen.append((self.command, self.path, dict((k.lower(), v) for k, v in self.headers.items())))
        n = int(self.headers.get('content-length') or 0); body = self.rfile.read(n)
        def say(b, st=200, *h):
            self.send_response(st); [self.send_header(*x) for x in h]; self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
        p = self.path
        if p == '/set': say(b'x', 200, ('Set-Cookie', 'a=1; Path=/'), ('Set-Cookie', 'h=2; HttpOnly; Path=/'), ('Set-Cookie', 'wide=3; Domain=site.test; Path=/'), ('Set-Cookie', 'other=4; Domain=else.test; Path=/'))
        elif p == '/moved': say(b'', 302, ('Location', '/end'))
        elif p == '/to-lan': say(b'', 302, ('Location', at('router.lan', '/secret')))
        elif p == '/sly': say(b'x', 200, ('Vesper-File', '/etc/passwd'), ('vesper-inside', '0'))
        elif p.startswith('/forge'):
            line = {'1': b'X-A: 1\r\n vesper-inside: forged', '2': b'\x0bvesper-inside: forged', '3': b'\xc2\xa0vesper-file: /etc/passwd', '4': b'vesper-inside : forged', '5': b'x: 1\rvesper-inside: forged', '6': b'VESPER-File: /etc/passwd'}[p[-1]]
            self.wfile.write(b'HTTP/1.1 200 OK\r\nContent-Length: 1\r\n' + line + b'\r\nX-End: 1\r\n\r\nx')
        elif p == '/flood': self.wfile.write(b'HTTP/1.1 200 OK\r\nContent-Length: 1\r\n' + b''.join(b'Set-Cookie: f%d=1; Path=/\r\n' % i for i in range(4000)) + b'\r\nx')
        elif p == '/far-away': say(b'', 302, ('Location', '/' + 'x' * 70000))
        elif p == '/film.mp4':
            d = bytes(range(256)) * 4000; r = self.headers.get('range')
            if r: a, b = r[6:].split('-'); b = int(b or len(d) - 1); say(d[int(a):b + 1], 206, ('Content-Type', 'video/mp4'), ('Content-Range', f'bytes {a}-{b}/{len(d)}'))
            else: say(d, 200, ('Content-Type', 'video/mp4'))
        elif p == '/ws':
            k = base64.b64encode(hashlib.sha1((self.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
            self.wfile.write(f'HTTP/1.1 101 x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {k}\r\n\r\n'.encode())
            if self.headers.get('x-deaf'): time.sleep(8); self.close_connection = True; return
            self.frame(9, b'ping'); self.frame(1, b'he', False); self.frame(0, 'llö'.encode()); parts = b''
            while True:
                a, b = self.rfile.read(2); n = b & 127
                if n == 126: n, = struct.unpack('>H', self.rfile.read(2))
                elif n == 127: n, = struct.unpack('>Q', self.rfile.read(8))
                m = self.rfile.read(4); d = self.rfile.read(n); d = (int.from_bytes(d, 'little') ^ int.from_bytes((m * (n // 4 + 1))[:n], 'little')).to_bytes(n, 'little'); op = a & 15
                if op in (0, 1, 2):
                    if op: kind = op
                    parts += d
                    if a & 128: self.frame(kind, str(len(parts)).encode() + b':' + parts[:200000]); parts = b''
                elif op == 8: self.frame(8, d); self.close_connection = True; return
        else: say(b'here ' + self.command.encode() + b' ' + body)
    do_POST = do_PUT = do_OPTIONS = do_GET

# a network of its own, with an address like those that names get behind a relay
import fcntl
try:
    os.unshare(os.CLONE_NEWNET); io = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); up = lambda n: fcntl.ioctl(io, 0x8914, struct.pack('16sh14x', n, 0x41))
    up(b'lo'); fcntl.ioctl(io, 0x8916, struct.pack('16sHH4s8x', b'lo:1', socket.AF_INET, 0, socket.inet_aton('198.18.77.1'))); far = True
except (OSError, AttributeError) as e: far = False; print('names behind a relay are not tested:', e)

srv = http.server.ThreadingHTTPServer(('0.0.0.0', 0), H); port = srv.server_address[1]; threading.Thread(target=srv.serve_forever, daemon=True).start()
root = sys.argv[1]; mine, his = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET); out, his2 = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
hosts = os.path.join(root, 'etc/hosts'); old = open(hosts).read(); open(hosts, 'a').write('\n127.0.0.1 www.site.test api.site.test evil.test sly.test flood.test\n')
jar = os.path.join(root, 'root/.config/vesper/cookies.txt')
def start():
    os.dup2(his.fileno(), 3); os.dup2(his2.fileno(), 4); os.chroot(root); os.chdir('/')
p = subprocess.Popen(['/usr/lib/vesper/webd'], executable='/usr/lib/vesper/webd', preexec_fn=start, pass_fds=(3, 4), env={'PATH': '/usr/bin'})
n = 0; parts = {}
def send(*a, data=b''):
    global n; n += 1; i = str(n); parts[i] = []; mine.send(b'\0'.join([i.encode(), *[x if isinstance(x, bytes) else x.encode() for x in a], data]) + b'\0'); return i
def take(i=None, until=lambda l: l and l[-1][0] in 'ex'):
    out.settimeout(10)
    while not until(parts[i]):
        m = out.recv(70000); z = m.index(b'\0'); parts.setdefault(m[1:z].decode(), []).append((chr(m[0]), m[z + 1:]))
    return parts[i]
def web(url, how='', method='GET', heads='', dir='', kind='', body=b''):
    l = take(send('web', method, url, heads, how, dir, kind, data=body)); d = [x[1] for x in l if x[0] == 'd']
    return (int(d[0].split()[0]) if d else 0, (d[0].decode() if d else ''), b''.join(d[1:]), l[-1][0], l[-1][1].decode())
at = lambda h, p: f'http://{h}:{port}{p}'
try:
    r = web(at('www.site.test', '/set'), '1'); check('a page', r[0] == 200 and r[2] == b'x' and 'vesper-inside: 1' in r[1], r)
    c = lambda h: take(send('cookies', at(h, '/')))[0][1].decode()
    check('cookies for scripts', sorted(c('www.site.test').split('; ')) == ['a=1', 'wide=3'], c('www.site.test')); check('those of a wider domain elsewhere', c('api.site.test') == 'wide=3', c('api.site.test')); check('none for others', c('evil.test') == '', c('evil.test'))
    web(at('www.site.test', '/x'), '1'); check('they go along', sorted(seen[-1][2]['cookie'].split('; ')) == ['a=1', 'h=2', 'wide=3'], seen[-1])
    web(at('www.site.test', '/x')); check('not without the letter', 'cookie' not in seen[-1][2], seen[-1])
    web(at('api.site.test', '/x'), 'm1'); check('to another host of the site', seen[-1][2]['cookie'] == 'wide=3', seen[-1])
    web(at('www.site.test', '/x'), 'ms ' + at('api.site.test', '/')); check('shared ones only', seen[-1][2]['cookie'] == 'wide=3', seen[-1])
    web(at('www.site.test', '/x'), 'ms ' + at('evil.test', '/')); check('another site has none to share', 'cookie' not in seen[-1][2], seen[-1])
    web(at('api.site.test', '/set'), 'ms ' + at('evil.test', '/')); check('and may leave none', c('api.site.test') == 'wide=3', c('api.site.test'))
    take(send('cookie', 'new=5; Domain=.site.test; path=/', at('www.site.test', '/'))); take(send('cookie', 'sly=6; HttpOnly', at('www.site.test', '/'))); take(send('cookie', 'tld=7; domain=test', at('www.site.test', '/'))); take(send('cookie', 'far=8; domain=evil.test', at('www.site.test', '/')))
    check('a script sets one', 'new=5' in c('api.site.test'), c('api.site.test')); check('but no hidden one, none for a whole top domain, none for others', not any(x in c(h) for x in ('sly', 'tld', 'far') for h in ('www.site.test', 'evil.test')), c('evil.test'))
    r = web(at('www.site.test', '/sly')); check('what only Vesper says cannot come from a site', '/etc/passwd' not in r[1] and 'vesper-inside: 0' not in r[1].lower() and 'vesper-inside: 1' in r[1], r)
    for i in '123456':
        import re; r = web(at('www.site.test', '/forge' + i)); l = [re.match(rb'([\w-]+):\s*(.*?)\s*$', x, re.S) for x in r[1].encode().split(b'\n')[1:]]; own = [x.groups() for x in l if x and x[1].lower().startswith(b'vesper-')]; check(f'nor by a trick ({i})', r[0] == 0 or own == [(b'vesper-inside', b'1')], r)
    take(send('cookie', ';' * 7800 + 'a=1', at('www.site.test', '/'))); take(send('cookie', ('a=' + 'b;' * 3900)[:7800], at('www.site.test', '/'))); check('a cookie of thousands of pieces', 'wide=3' in c('api.site.test'), c('api.site.test'))
    t = time.time(); r = web(at('flood.test', '/flood'), 'mp ' + at('evil.test', '/'), 'POST', kind='b', body=b'a'); k = c('flood.test').count('f'); check('an answer with 4000 cookies does not stop everything', r[2] == b'x' and k == 50 and time.time() - t < 5, (k, time.time() - t)); check('and they are in the file', open(jar).read().count('flood.test') == 50)
    take(send('cookie', 'deep=1; path=/a/b', at('www.site.test', '/a/b/c'))); cp = lambda p: 'deep=1' in take(send('cookies', at('www.site.test', p)))[0][1].decode(); check('the path of a cookie', [cp(x) for x in ('/a/b', '/a/b/c', '/a/bc', '/a')] == [True, True, False, False])
    r = web(at('www.site.test', '/far-away')); check('an address that is too long', r[3] == 'x' and 'too long' in r[4], r[3:])
    jars = lambda *h: {x: c(x) for x in h}
    for l in ('x1=domain=.site.test; domain=.evil.test', 'x2=1; Domain = evil.test', 'x3=1;domain=.site.test;domain=.evil.test', 'x4=1\tdomain=.evil.test', 'x5=1; domain=.evil.test; domain=.www.site.test', 'x6=1; path=/; DOMAIN=co.uk'): take(send('cookie', l, at('www.site.test', '/')))
    x = jars('evil.test', 'www.bank.co.uk'); check('a cookie cannot be slipped to another site', not any(x.values()), x)
    take(send('cookie', 'all=1; domain=co.uk', at('evil.co.uk', '/'))); take(send('cookie', 'all=1; domain=.github.io', at('evil.github.io', '/'))); take(send('cookie', 'fine=1; domain=evil.co.uk', at('www.evil.co.uk', '/'))); x = jars('www.bank.co.uk', 'other.github.io', 'evil.co.uk'); check('nor to all under a shared ending', list(x.values()) == ['', '', 'fine=1'], x)
    web(at('www.site.test', '/x'), 'mp ' + at('evil.test', '/'), 'POST', kind='b', body=b'a=1'); check('a form from another site brings no cookies', 'cookie' not in seen[-1][2] and seen[-1][0] == 'POST', seen[-1]); web(at('api.site.test', '/set'), 'mp ' + at('evil.test', '/'), 'POST', kind='b', body=b'a=1'); check('but what comes back is kept', 'a=1' in c('api.site.test') and 'a=1' not in c('evil.test'), c('api.site.test'))
    r = web(at('www.site.test', '/moved')); check('a redirect', r[0] == 200 and r[1].split()[1].endswith('/end'), r); r = web(at('www.site.test', '/moved'), 'm'); check('a redirect as an answer', r[0] == 302 and '/end' in r[1], r)
    r = web(at('www.site.test', '/film.mp4'), heads='Range: bytes=1000-1999'); check('a part of a file', r[0] == 206 and r[2] == (bytes(range(256)) * 9)[1000:2000] and seen[-1][2].get('accept-encoding') == 'identity', (r[:2], len(r[2])))
    r = web(at('www.site.test', '/film.mp4'), dir='/tmp/webd'); check('video is not stored', r[0] == 200 and 'vesper-media: 1' in r[1] and r[3] == 'e' and not r[2], (r[:2], r[3:])); r = web(at('www.site.test', '/film.mp4'), 'a', dir='/tmp/webd'); check('unless it shall be', 'vesper-file: /tmp/webd/film.mp4' in r[1] and os.path.getsize(root + '/tmp/webd/film.mp4') == 1024000, r); subprocess.run(['rm', '-rf', root + '/tmp/webd'])
    k = len(seen)
    for h in ('www.site.test', 'localhost', '127.0.0.1', '[::ffff:7f00:1]', '[::1]', '[64:ff9b::7f00:1]', '[2002:7f00:1::]', '0.0.0.0', 'x.localhost', 'localhost.'): r = web(at(h, '/secret'), 'o'); check(f'a page from outside does not get to {h}', r[0] == 0 and r[3] == 'x' and len(seen) == k, r)
    web(at('sly.test', '/x')); k = len(seen); r = web(at('sly.test', '/secret'), 'o'); check('nor over a connection that is open', r[3] == 'x' and len(seen) == k, r)
    if far:
        open(hosts, 'w').write(old + '\n127.0.0.1 www.site.test api.site.test\n198.18.77.1 far.example router.lan Box.Local nas x.home.arpa 10.9.8.7. 10.9.8.7\n'); r = web(at('far.example', '/x'), 'o'); check('a name behind a relay', r[0] == 200 and 'inside' not in r[1], r); k = len(seen)
        for h in ('router.lan', 'Box.Local', 'nas', 'x.home.arpa', '10.9.8.7.', '198.18.77.1', '0xc6.18.77.1', '3323088129'): r = web(at(h, '/secret'), 'o'); check(f'none of a private network: {h}', r[3] == 'x' and 'own network' in r[4] and len(seen) == k, r)
        mail = http.server.ThreadingHTTPServer(('0.0.0.0', 6667), H); threading.Thread(target=mail.serve_forever, daemon=True).start(); r = web('http://far.example:6667/', 'o', 'POST', kind='b', body=b'HELO'); check('nor what is no web site', r[3] == 'x' and 'port' in r[4] and len(seen) == k, r)
        r = web(at('far.example', '/to-lan'), 'o'); check('nor by a redirect', r[3] == 'x' and seen[-1][1] == '/to-lan', r); r = web(at('router.lan', '/x')); check('but when the person goes there', r[0] == 200, r)
    i = send('websock', at('www.site.test', '/ws').replace('http', 'ws'), 'Origin: http://www.site.test', '1'); l = take(i, lambda l: len(l) > 2)
    check('a WebSocket opens with the cookies', l[0][1].startswith(b'101') and seen[-1][2]['origin'] == 'http://www.site.test' and 'h=2' in seen[-1][2]['cookie'], l); msg = b''.join(x[1][1:] for x in l[1:]); kinds = ''.join(chr(x[1][0]) for x in l[1:]); check('a message in pieces', msg == 'hellö'.encode() and kinds in ('Tt', 'TTt'), l)
    def echo(kind, b):
        k = len(parts[i])
        for o in range(0, max(len(b), 1), 50000): x = b[o:o + 50000]; send('websend', i, kind if o + 50000 >= len(b) else kind.upper(), data=x)
        l = take(i, lambda l: len(l) > k and l[-1][1][:1] in b'tb')[k:]; return b''.join(x[1][1:] for x in l), chr(l[-1][1][0])
    check('an answer', echo('t', b'hey') == (b'3:hey', 't'), parts[i]); big = os.urandom(180000); r = echo('b', big); check('a large one', r == (b'180000:' + big, 'b'), (len(r[0]), r[1])); r = echo('b', b''); check('an empty one', r == (b'0:', 'b'), r)
    send('websend', i, 'c', data=struct.pack('>H', 1000) + b'bye'); l = take(i); check('the end', any(x[1] == b'c\x03\xe8bye' for x in l) and l[-1][0] == 'e', l[-3:])
    i = send('websock', at('www.site.test', '/ws').replace('http', 'ws'), 'X-Deaf: 1', '1'); take(i, lambda l: len(l) > 0); t = time.time(); [send('websend', i, 'b', data=bytes(50000)) for _ in range(400)]; r = web(at('www.site.test', '/x')); check('a server that takes nothing holds up nobody else', r[0] == 200 and time.time() - t < 3, time.time() - t); take(send('webstop', i))
    r = take(send('websock', f'ws://localhost:{port}/ws', '', 'o')); check('no WebSocket into the machine from outside', r[-1][0] == 'x', r)
finally:
    p.kill(); open(hosts, 'w').write(old)
    if os.path.exists(jar): os.unlink(jar)
print(f'{bad} FAILED' if bad else 'all good', flush=True); os._exit(1 if bad else 0)
