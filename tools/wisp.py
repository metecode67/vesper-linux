#!/usr/bin/env python3
"""wisp.py [--listen 127.0.0.1:8771] [--lan] [--key KEY]

Lets a Vesper machine open connections of any kind: ssh, git, every web site.  A page cannot do that itself; this small program
does it for the page, on your own computer.  It needs Python 3.8, no rights and no packages, and runs on Linux, macOS and Windows.
It speaks Wisp 1 (https://github.com/MercuryWorkshop/wisp-protocol): TCP and UDP streams over one WebSocket.

Put the address it prints into Settings > Network of Vesper.  It contains a key: whoever has that can use your connection, so do not
hand it around.  The key is kept in ~/.vesper-relay, so the address stays the same.  Addresses of your own network are refused unless you say --lan.  Even then a site on the
internet cannot pass itself off as one of your devices: a name such as git.example.com that leads into your network is refused, unless
you name it: --name git.example.com=10.1.2.3.  If HTTPS_PROXY is set, TCP goes through that.
"""
import argparse, asyncio, base64, concurrent.futures, errno, hashlib, hmac, ipaddress, os, re, secrets, socket, struct, sys, urllib.parse

a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument('--listen', default='127.0.0.1:8771'); a.add_argument('--lan', action='store_true', help='allow addresses and devices of the local network and of this computer')
a.add_argument('--key', default=os.environ.get('VESPER_RELAY_KEY')); a.add_argument('--proxy', default=os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy') or '')
a.add_argument('--name', action='append', default=[], metavar='NAME=ADDRESS', help='a name of your own, or one that leads into your network'); a.add_argument('--quiet', action='store_true')
a = a.parse_args()
if not a.key:
    at = os.path.join(os.path.expanduser('~'), '.vesper-relay')
    try: a.key = open(at).read().strip()
    except OSError: pass
    if not a.key:
        a.key = secrets.token_urlsafe(18)
        try:
            with os.fdopen(os.open(at, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f: f.write(a.key + '\n')
        except OSError: pass
CONNECT, DATA, CONTINUE, CLOSE = 1, 2, 3, 4
NAMES = dict(x.split('=', 1) for x in a.name)
ROOM = 256                                              # packets that may wait for a stream
MOST = 1000                                             # streams of one page at a time
say = (lambda *x: None) if a.quiet else (lambda *x: print(*x, file=sys.stderr, flush=True))

NEAR = re.compile(r'[^.]+|(.+\.)?fritz\.box|.+\.(local|lan|home|home\.arpa|internal|intranet|private|corp|localdomain|localhost)', re.I)

class Refused(Exception): pass

def near(host):
    """With --lan: may this lead into the own network?  An address and the names of devices may, and what the user has named."""
    if not a.lan: return False
    if host in NAMES or NEAR.fullmatch(host.rstrip('.')): return True
    try: ipaddress.ip_address(host.split('%')[0]); return True
    except ValueError: return False

def fine(ip):
    """Is this an address on the internet, rather than one of this computer or its network?  IPv6 can also hide an IPv4 address."""
    ip = ipaddress.ip_address(ip.split('%')[0]); l = [getattr(ip, 'ipv4_mapped', None) or ip]
    if l[0].version == 6:
        if ip.is_site_local: return False
        if ip in ipaddress.ip_network('64:ff9b::/96') or int(ip) >> 32 == 0: l.append(ipaddress.IPv4Address(int(ip) & 0xffffffff))
        l += [x for x in (ip.sixtofour, *(ip.teredo or ())) if x]
    return all(x.is_global and not x.is_multicast for x in l)

def known(host):
    if not re.fullmatch(r'[\w.:%-]{1,255}', host, re.A): raise socket.gaierror('not the name of a host')

async def addresses(host, port, kind, all_of_them=False):
    """Looks a name up and checks what comes out of it; whoever connects has to use these, not the name again."""
    known(host)
    l = await asyncio.get_running_loop().getaddrinfo(NAMES.get(host, host), port, type=kind)
    good = l if near(host) else [x for x in l if fine(x[4][0])]
    if not good or all_of_them and len(good) < len(l): raise Refused('it leads into your own network (python3 wisp.py --help says how to allow that)')
    l = good
    return sorted(l, key=lambda x: x[0] != socket.AF_INET)

async def dial(host, port):
    known(host)
    if a.proxy and host not in NAMES:
        try:
            if not near(host) and not fine(host): raise Refused('it is in your own network')
        except ValueError:                              # a name: the proxy looks it up.  This computer may not know it, or know that it is near
            try: await addresses(host, port, socket.SOCK_STREAM, True)
            except OSError: pass
        u = urllib.parse.urlsplit(a.proxy); r, w = await asyncio.open_connection(u.hostname, u.port or 80)
        auth = 'Proxy-Authorization: Basic ' + base64.b64encode(f'{urllib.parse.unquote(u.username)}:{urllib.parse.unquote(u.password or "")}'.encode()).decode() + '\r\n' if u.username else ''
        at = f'[{host}]:{port}' if ':' in host else f'{host}:{port}'
        try:
            w.write(f'CONNECT {at} HTTP/1.1\r\nHost: {at}\r\n{auth}\r\n'.encode()); head = await asyncio.wait_for(r.readuntil(b'\r\n\r\n'), 30)
            if head.split(b' ', 2)[1] != b'200': raise Refused('the proxy refused it')
        except BaseException: w.close(); raise
        return r, w
    last = None
    for _, _, _, _, at in await addresses(host, port, socket.SOCK_STREAM):
        try: return await asyncio.wait_for(asyncio.open_connection(at[0], at[1]), 12)
        except (OSError, asyncio.TimeoutError) as e: last = e
    raise last

class Datagrams(asyncio.DatagramProtocol):
    def __init__(self, got, lost): self.got, self.lost = got, lost
    def datagram_received(self, d, _): self.got(d)
    def error_received(self, e): self.lost()

class Client:
    def __init__(self, r, w): self.r, self.w, self.streams, self.turn, self.heard = r, w, {}, asyncio.Lock(), 0

    def frame(self, b, op=2):
        n = len(b); self.w.write(bytes([0x80 | op]) + (bytes([n]) if n < 126 else struct.pack('>BH', 126, n) if n < 65536 else struct.pack('>BQ', 127, n)) + b)
    def packet(self, kind, sid, b=b''): self.frame(struct.pack('<BI', kind, sid) + b)

    async def room(self):
        """Waits while the page is slower than the network.  One at a time: before Python 3.10 two could not wait for the same connection."""
        async with self.turn: await self.w.drain()

    async def pulse(self):
        """A page that has gone without a word, with a computer that was closed or lost its network, does not answer any more."""
        while True:
            await asyncio.sleep(30); self.heard += 1
            if self.heard > 3: self.w.transport.abort(); return
            self.frame(b'', 9)

    async def messages(self):
        whole = b''
        while True:
            h, n = await self.r.readexactly(2); op = h & 15; self.heard = 0
            if not n & 128: return                      # what a browser sends is masked
            n &= 127
            if n == 126: n, = struct.unpack('>H', await self.r.readexactly(2))
            elif n == 127: n, = struct.unpack('>Q', await self.r.readexactly(8))
            if n + len(whole) > 1 << 24: return
            mask, b = await self.r.readexactly(4), await self.r.readexactly(n)
            if n: b = (int.from_bytes(b, 'little') ^ int.from_bytes((mask * (n // 4 + 1))[:n], 'little')).to_bytes(n, 'little')
            if op == 8: return
            if op == 9: self.frame(b, 10); continue
            if op == 10: continue
            whole += b
            if h & 128: yield whole; whole = b''

    async def run(self):
        self.packet(CONTINUE, 0, struct.pack('<I', ROOM)); pulse = asyncio.ensure_future(self.pulse())
        try:
            async for m in self.messages():
                if len(m) < 5: continue
                kind, sid = struct.unpack_from('<BI', m); b = m[5:]
                if kind == CONNECT and len(b) > 3 and sid not in self.streams:
                    if len(self.streams) >= MOST: self.packet(CLOSE, sid, b'\x49'); continue
                    how, port = struct.unpack_from('<BH', b); q = asyncio.Queue(); q.tcp = how != 2; q.left = ROOM; self.streams[sid] = q
                    q.task = asyncio.ensure_future((self.udp if how == 2 else self.tcp)(sid, b[3:].decode('utf-8', 'replace'), port, q))
                elif kind == DATA and sid in self.streams:
                    q = self.streams[sid]
                    if q.tcp or q.qsize() < ROOM: q.put_nowait(b); q.left -= 1; self.more(sid, q)      # datagrams may get lost
                elif kind == CLOSE and sid in self.streams: self.streams.pop(sid).task.cancel()
        except (asyncio.IncompleteReadError, OSError): pass
        finally:
            pulse.cancel()
            for q in self.streams.values(): q.task.cancel()
            self.w.close()

    def more(self, sid, q):
        """New room only once all of the old is used up: then nothing is on its way that has not been counted."""
        if q.tcp and q.left < -4 * ROOM: q.task.cancel(); self.over(sid, 0x49)
        elif q.left <= 0 and q.qsize() <= ROOM // 2 and q.tcp: q.left = ROOM - q.qsize(); self.packet(CONTINUE, sid, struct.pack('<I', q.left))

    def over(self, sid, why):
        if self.streams.pop(sid, None): self.packet(CLOSE, sid, bytes([why]))

    def reason(self, e):
        if isinstance(e, Refused): return 0x48
        if isinstance(e, (asyncio.TimeoutError, TimeoutError)): return 0x43
        if isinstance(e, ConnectionRefusedError): return 0x44
        if getattr(e, 'errno', 0) in (errno.EMFILE, errno.ENFILE): return 0x49      # this computer allows no more; the page tries again
        return 0x42 if isinstance(e, (socket.gaierror, UnicodeError)) or getattr(e, 'errno', 0) in (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EADDRNOTAVAIL) else 3

    async def tcp(self, sid, host, port, q):
        w = up = None; why = 3
        try:
            r, w = await dial(host, port); say(f'{host}:{port}'); w.get_extra_info('socket').setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
            async def send():
                while True:
                    b = await q.get()
                    if b: w.write(b); await w.drain(); self.more(sid, q)
                    elif w.can_write_eof(): w.write_eof(); return    # nothing more comes, but the answer may (see half() in web/net.js)
            up = asyncio.ensure_future(send())
            while True:
                b = await r.read(32768)
                if not b: why = 2; break
                self.packet(DATA, sid, b); await self.room()
        except asyncio.CancelledError: raise
        except Exception as e: why = self.reason(e); say(f'{host if host.isprintable() else "?"}:{port} failed: {e or type(e).__name__}')
        finally:
            if up: up.cancel()
            if w: w.close()
            self.over(sid, why)

    async def udp(self, sid, host, port, q):
        t = None; why = 2
        try:
            f, _, _, _, at = (await addresses(host, port, socket.SOCK_DGRAM))[0]; lost = asyncio.get_running_loop().create_future()
            t, _ = await asyncio.get_running_loop().create_datagram_endpoint(lambda: Datagrams(lambda d: self.w.transport.get_write_buffer_size() < 1 << 22 and self.packet(DATA, sid, d), lambda: lost.done() or lost.set_result(1)), remote_addr=at[:2], family=f)
            while True: t.sendto(await asyncio.wait_for(q.get(), 120))
        except asyncio.CancelledError: raise
        except Exception as e: why = self.reason(e)
        finally:
            if t: t.close()
            self.over(sid, why)

async def visit(r, w):
    try: head = (await asyncio.wait_for(r.readuntil(b'\r\n\r\n'), 15)).decode('latin1').split('\r\n')
    except Exception: w.close(); return                 # not a browser
    path = head[0].split(' ')[1] if head[0].count(' ') == 2 else ''; h = {k.strip().lower(): v.strip() for k, _, v in (l.partition(':') for l in head[1:])}
    if not hmac.compare_digest(path.strip('/').encode(), a.key.encode()) or 'sec-websocket-key' not in h:
        w.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); w.close(); return
    ok = base64.b64encode(hashlib.sha1((h['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
    w.write(f'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {ok}\r\n\r\n'.encode())
    say('a page has connected'); await Client(r, w).run(); say('a page has left')

def more_files():
    """macOS lets a program have 256 files and connections unless it asks for more."""
    try:
        import resource; n, most = resource.getrlimit(resource.RLIMIT_NOFILE); want = 4096 if most == resource.RLIM_INFINITY else min(most, 4096)
        if n != resource.RLIM_INFINITY and n < want: resource.setrlimit(resource.RLIMIT_NOFILE, (want, most))
    except (ImportError, OSError, ValueError): pass         # Windows

async def main():
    more_files(); asyncio.get_running_loop().set_default_executor(concurrent.futures.ThreadPoolExecutor(64))     # names that nobody answers for must not hold up the others
    host, _, port = a.listen.rpartition(':')
    try: s = await asyncio.start_server(visit, host.strip('[]'), int(port), limit=1 << 20)
    except OSError as e: sys.exit(f'The relay cannot listen at {a.listen}: {e.strerror or e}.  Perhaps it runs already.  Another port: --listen 127.0.0.1:8772')
    port = s.sockets[0].getsockname()[1]
    print(f'The relay runs until you press Ctrl+C.  Its address, for Settings > Network in Vesper:\n\n    ws://{host}:{port}/{a.key}/\n', flush=True)
    async with s: await s.serve_forever()

try: asyncio.run(main())
except KeyboardInterrupt: pass
