#!/usr/bin/env python3
"""relay.py [--listen 127.0.0.1:8770] [--nat] [--net 10.77.0.0/24] [--dns 1.1.1.1]

A network for Vesper machines: Ethernet frames over a WebSocket, on one side the page, on the other a TAP device of this
computer.  Needs Linux and root.  Machines get an address by DHCP and reach this computer and each other; with --nat they
reach the rest of the world through it, too (turns on forwarding and adds an nftables rule while it runs).

The address it prints contains a key.  Anything that knows it is on your network, so do not hand it around, and put a TLS
proxy in front if it is to be reachable from elsewhere.
"""
import argparse, asyncio, base64, fcntl, hashlib, hmac, ipaddress, os, secrets, signal, socket, struct, subprocess

a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
a.add_argument('--listen', default='127.0.0.1:8770'); a.add_argument('--nat', action='store_true'); a.add_argument('--net', default='10.77.0.0/24')
a.add_argument('--dns', default='1.1.1.1'); a.add_argument('--tap', default='vesper0'); a.add_argument('--key', default=os.environ.get('VESPER_RELAY_KEY') or secrets.token_urlsafe(18))
a = a.parse_args()
net = ipaddress.ip_network(a.net); gw = net[1]; pool = [net[i] for i in range(10, min(net.num_addresses - 1, 250))]
clients, where, leases = {}, {}, {}          # writer -> lock-free send; MAC -> writer; MAC -> address

tap = os.open('/dev/net/tun', os.O_RDWR | os.O_NONBLOCK)
fcntl.ioctl(tap, 0x400454ca, struct.pack('16sH22x', a.tap.encode(), 0x0002 | 0x1000))      # TUNSETIFF, TAP without header
def ifctl(op, arg):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as c: return fcntl.ioctl(c, op, struct.pack('16s24s', a.tap.encode(), arg))
sa = lambda ip: struct.pack('HH4s', socket.AF_INET, 0, ip.packed)
ifctl(0x8916, sa(gw)); ifctl(0x891c, sa(net.netmask)); ifctl(0x8914, struct.pack('H', 0x1043))      # address, netmask, up
mac = ifctl(0x8927, b'')[18:24]

def ws_send(w, frame, op=2):
    n = len(frame)
    if w.transport.get_write_buffer_size() > 4 << 20: return                             # too slow: drop, like a wire
    w.write(bytes([0x80 | op]) + (bytes([n]) if n < 126 else struct.pack('>BH', 126, n)) + frame)

def csum(b):
    s = sum(struct.unpack(f'>{len(b) // 2}H', b[:len(b) & ~1])) + (b[-1] << 8 if len(b) & 1 else 0)
    while s >> 16: s = (s & 0xffff) + (s >> 16)
    return ~s & 0xffff

def dhcp(f):
    """The answer to a DHCP request, or None if the frame is something else."""
    if len(f) < 282 or f[12:14] != b'\x08\0' or f[23] != 17 or f[36:38] != b'\0\x43' or f[42] != 1: return None
    opt, p = {}, 282
    while p + 1 < len(f) and f[p] != 255:
        if f[p] == 0: p += 1; continue
        opt[f[p]] = f[p + 2:p + 2 + f[p + 1]]; p += 2 + f[p + 1]
    kind = {1: 2, 3: 5}.get(opt.get(53, b'\0')[0])                                         # discover -> offer, request -> ack
    if not kind: return None
    m = f[70:76]; ip = leases.get(m)
    if not ip:
        free = [x for x in pool if x not in leases.values()]
        if not free: return None
        ip = leases[m] = free[0]
    if kind == 5 and opt.get(50, ip.packed) != ip.packed: kind = 6
    o = bytes([53, 1, kind, 54, 4]) + gw.packed + bytes([51, 4, 0, 1, 81, 128, 1, 4]) + net.netmask.packed + b'\x03\x04' + gw.packed + b'\x06\x04' + socket.inet_aton(a.dns) + b'\xff'
    b = bytes([2, 1, 6, 0]) + f[46:50] + bytes(8) + (ip.packed if kind != 6 else bytes(4)) + gw.packed + bytes(4) + m + bytes(10 + 192) + b'\x63\x82\x53\x63' + o
    u = struct.pack('>4H', 67, 68, 8 + len(b), 0) + b
    h = struct.pack('>BBHHHBBH4s4s', 0x45, 0, 20 + len(u), 0, 0, 64, 17, 0, gw.packed, b'\xff' * 4)
    return m + mac + b'\x08\0' + h[:10] + struct.pack('>H', csum(h)) + h[12:] + u

def deliver(f, src):
    """A frame goes where its address was last seen; one to everybody goes everywhere."""
    if len(f) < 14: return
    w = where.get(f[:6])
    for c in ([w] if w else list(clients)) if f[:6] != mac else []:
        if c is not src: ws_send(c, f)
    if src and not w:
        try: os.write(tap, f)
        except OSError: pass

def from_tap():
    for _ in range(64):
        try: f = os.read(tap, 2048)
        except BlockingIOError: return
        deliver(f, None)

async def client(r, w):
    try:
        head = (await asyncio.wait_for(r.readuntil(b'\r\n\r\n'), 10)).decode('latin1').split('\r\n')
        h = {k.lower(): v.strip() for k, _, v in (x.partition(':') for x in head[1:])}; path = head[0].split(' ')[1].strip('/')
        if not hmac.compare_digest(path.encode(), a.key.encode()) or 'sec-websocket-key' not in h:
            w.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return
        k = base64.b64encode(hashlib.sha1((h['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        w.write(f'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {k}\r\n\r\n'.encode())
        w.get_extra_info('socket').setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        clients[w] = 1; print('a machine connected,', len(clients), 'now', flush=True); msg = b''
        while True:
            b0, b1 = await r.readexactly(2); n = b1 & 127
            if n == 126: n, = struct.unpack('>H', await r.readexactly(2))
            elif n == 127: n, = struct.unpack('>Q', await r.readexactly(8))
            if n > 65536 or not b1 & 128: break
            key = await r.readexactly(4); d = await r.readexactly(n)
            d = (int.from_bytes(d, 'little') ^ int.from_bytes((key * (n // 4 + 1))[:n], 'little')).to_bytes(n, 'little') if n else d
            op = b0 & 15
            if op == 8: break
            if op == 9: ws_send(w, d, 10); continue
            if op > 2: continue
            msg += d
            if not b0 & 128: continue
            f, msg = msg, b''
            if len(f) < 14 or len(f) > 1518: continue
            if not f[6] & 1: where[f[6:12]] = w
            ans = dhcp(f)
            if ans: ws_send(w, ans)
            else: deliver(f, w)
    except (asyncio.IncompleteReadError, asyncio.TimeoutError, ConnectionError, ValueError, IndexError, asyncio.LimitOverrunError): pass
    finally:
        if clients.pop(w, None): print('a machine left,', len(clients), 'now', flush=True)
        for m in [m for m, x in where.items() if x is w]: del where[m]
        w.close()

async def main():
    host, port = a.listen.rsplit(':', 1)
    loop, me = asyncio.get_running_loop(), asyncio.current_task(); loop.add_reader(tap, from_tap)
    for g in signal.SIGINT, signal.SIGTERM, signal.SIGHUP: loop.add_signal_handler(g, me.cancel)
    s = await asyncio.start_server(client, host, int(port))
    print(f'Machine > Network > Relay:  ws://{a.listen}/{a.key}\nthis computer is {gw} for the machines', flush=True)
    await asyncio.Event().wait()

fwd = '/proc/sys/net/ipv4/ip_forward'; old = open(fwd).read(); nat = False
try:
    if a.nat:
        nat = True; subprocess.run(['nft', '-f', '-'], check=True, input=f'table ip vesper {{ chain post {{ type nat hook postrouting priority 100; ip saddr {net} oifname != "{a.tap}" masquerade; }}; }}'.encode()); open(fwd, 'w').write('1')
    asyncio.run(main())
except (KeyboardInterrupt, asyncio.CancelledError): pass
finally:
    if nat: open(fwd, 'w').write(old); subprocess.run(['nft', 'delete', 'table', 'ip', 'vesper'], stderr=subprocess.DEVNULL)
