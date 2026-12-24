#!/usr/bin/env python3
"""wisp.py [--listen 127.0.0.1:8771] [--lan] [--key KEY]

Lets a Vesper machine open connections of any kind: ssh, git, every web site.  A page cannot do that itself; this small program
does it for the page, on your own computer.  It needs Python 3.8, no rights and no packages, and runs on Linux, macOS and Windows.
It speaks Wisp 1 (https://github.com/MercuryWorkshop/wisp-protocol): TCP and UDP streams over one WebSocket.

Put the address it prints into Settings > Network of Vesper.  It contains a key: whoever has that can use your connection, so do not
hand it around.  The key is kept in ~/.vesper-relay, so the address stays the same.  Addresses of your own network are refused unless you say --lan.  If HTTPS_PROXY is set, TCP goes through that.
"""
import argparse, asyncio, base64, hashlib, hmac, ipaddress, os, secrets, socket, struct, sys, urllib.parse

a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument('--listen', default='127.0.0.1:8771'); a.add_argument('--lan', action='store_true', help='allow addresses of the local network and of this computer')
a.add_argument('--key', default=os.environ.get('VESPER_RELAY_KEY')); a.add_argument('--proxy', default=os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy') or '')
a.add_argument('--name', action='append', default=[], metavar='NAME=ADDRESS', help='a name of your own'); a.add_argument('--quiet', action='store_true')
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
say = (lambda *x: None) if a.quiet else (lambda *x: print(*x, file=sys.stderr, flush=True))

class Refused(Exception): pass

def fine(ip):
    ip = ipaddress.ip_address(ip.split('%')[0]); ip = getattr(ip, 'ipv4_mapped', None) or ip
    return a.lan or ip.is_global and not ip.is_multicast

async def addresses(host, port, kind):
    """Looks a name up and checks what comes out of it; whoever connects has to use these, not the name again."""
    l = await asyncio.get_running_loop().getaddrinfo(NAMES.get(host, host), port, type=kind)
    l = [x for x in l if fine(x[4][0])]
    if not l: raise Refused(host)
    return sorted(l, key=lambda x: x[0] != socket.AF_INET)

async def dial(host, port):
    if a.proxy and host not in NAMES:
        try:
            if not fine(host): raise Refused(host)
        except ValueError: pass                         # a name: the proxy looks it up
        u = urllib.parse.urlsplit(a.proxy); r, w = await asyncio.open_connection(u.hostname, u.port or 80)
        auth = 'Proxy-Authorization: Basic ' + base64.b64encode(f'{urllib.parse.unquote(u.username)}:{urllib.parse.unquote(u.password or "")}'.encode()).decode() + '\r\n' if u.username else ''
        at = f'[{host}]:{port}' if ':' in host else f'{host}:{port}'
        w.write(f'CONNECT {at} HTTP/1.1\r\nHost: {at}\r\n{auth}\r\n'.encode()); head = await r.readuntil(b'\r\n\r\n')
        if head.split(b' ', 2)[1] != b'200': w.close(); raise Refused(host)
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
    def __init__(self, r, w): self.r, self.w, self.streams = r, w, {}

    def frame(self, b, op=2):
        n = len(b); self.w.write(bytes([0x80 | op]) + (bytes([n]) if n < 126 else struct.pack('>BH', 126, n) if n < 65536 else struct.pack('>BQ', 127, n)) + b)
    def packet(self, kind, sid, b=b''): self.frame(struct.pack('<BI', kind, sid) + b)

    async def messages(self):
        whole = b''
        while True:
            h, n = await self.r.readexactly(2); op = h & 15
            if not n & 128: return                      # what a browser sends is masked
            n &= 127
            if n == 126: n, = struct.unpack('>H', await self.r.readexactly(2))
            elif n == 127: n, = struct.unpack('>Q', await self.r.readexactly(8))
            if n > 1 << 24: return
            mask, b = await self.r.readexactly(4), await self.r.readexactly(n)
            if n: b = (int.from_bytes(b, 'little') ^ int.from_bytes((mask * (n // 4 + 1))[:n], 'little')).to_bytes(n, 'little')
            if op == 8: return
            if op == 9: self.frame(b, 10); continue
            if op == 10: continue
            whole += b
            if h & 128: yield whole; whole = b''

    async def run(self):
        self.packet(CONTINUE, 0, struct.pack('<I', ROOM))
        try:
            async for m in self.messages():
                if len(m) < 5: continue
                kind, sid = struct.unpack_from('<BI', m); b = m[5:]
                if kind == CONNECT and len(b) > 3 and sid not in self.streams:
                    how, port = struct.unpack_from('<BH', b); q = asyncio.Queue(); q.tcp = how != 2; q.left = ROOM; self.streams[sid] = q
                    q.task = asyncio.ensure_future((self.udp if how == 2 else self.tcp)(sid, b[3:].decode('utf-8', 'replace'), port, q))
                elif kind == DATA and sid in self.streams: q = self.streams[sid]; q.put_nowait(b); q.left -= 1; self.more(sid, q)
                elif kind == CLOSE and sid in self.streams: self.streams.pop(sid).task.cancel()
        except (asyncio.IncompleteReadError, ConnectionError): pass
        finally:
            for q in self.streams.values(): q.task.cancel()
            self.w.close()

    def more(self, sid, q):
        """New room only once all of the old is used up: then nothing is on its way that has not been counted."""
        if q.tcp and q.left < -4 * ROOM: q.task.cancel(); self.over(sid, 0x49)
        elif q.left <= 0 and q.qsize() <= ROOM // 2 and q.tcp: q.left = ROOM - q.qsize(); self.packet(CONTINUE, sid, struct.pack('<I', q.left))

    def over(self, sid, why):
        if self.streams.pop(sid, None): self.packet(CLOSE, sid, bytes([why]))

    def reason(self, e): return 0x48 if isinstance(e, Refused) else 0x42 if isinstance(e, socket.gaierror) else 0x43 if isinstance(e, asyncio.TimeoutError) else 0x44 if isinstance(e, ConnectionRefusedError) else 3

    async def tcp(self, sid, host, port, q):
        w = up = None; why = 3
        try:
            r, w = await dial(host, port); say(f'{host}:{port}')
            async def send():
                while True: w.write(await q.get()); await w.drain(); self.more(sid, q)
            up = asyncio.ensure_future(send())
            while True:
                b = await r.read(32768)
                if not b: why = 2; break
                self.packet(DATA, sid, b); await self.w.drain()
        except asyncio.CancelledError: raise
        except Exception as e: why = self.reason(e); say(f'{host}:{port} failed: {e or type(e).__name__}')
        finally:
            if up: up.cancel()
            if w: w.close()
            self.over(sid, why)

    async def udp(self, sid, host, port, q):
        t = None; why = 2
        try:
            f, _, _, _, at = (await addresses(host, port, socket.SOCK_DGRAM))[0]; lost = asyncio.get_running_loop().create_future()
            t, _ = await asyncio.get_running_loop().create_datagram_endpoint(lambda: Datagrams(lambda d: self.packet(DATA, sid, d), lambda: lost.done() or lost.set_result(1)), remote_addr=at[:2], family=f)
            while True: t.sendto(await asyncio.wait_for(q.get(), 120))
        except asyncio.CancelledError: raise
        except Exception as e: why = self.reason(e)
        finally:
            if t: t.close()
            self.over(sid, why)

async def visit(r, w):
    try: head = (await asyncio.wait_for(r.readuntil(b'\r\n\r\n'), 15)).decode('latin1').split('\r\n')
    except Exception: w.close(); return
    path = head[0].split(' ')[1] if head[0].count(' ') == 2 else ''; h = {k.strip().lower(): v.strip() for k, _, v in (l.partition(':') for l in head[1:])}
    if not hmac.compare_digest(path.strip('/').encode(), a.key.encode()) or 'sec-websocket-key' not in h:
        w.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); w.close(); return
    ok = base64.b64encode(hashlib.sha1((h['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
    w.write(f'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {ok}\r\n\r\n'.encode())
    say('a page has connected'); await Client(r, w).run(); say('a page has left')

async def main():
    host, _, port = a.listen.rpartition(':'); s = await asyncio.start_server(visit, host.strip('[]'), int(port), limit=1 << 20)
    port = s.sockets[0].getsockname()[1]
    print(f'The relay runs until you press Ctrl+C.  Its address, for Settings > Network in Vesper:\n\n    ws://{host}:{port}/{a.key}/\n', flush=True)
    async with s: await s.serve_forever()

try: asyncio.run(main())
except KeyboardInterrupt: pass
