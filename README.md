# Vesper Linux

A Linux distribution in one HTML file. Open `vesper.html` and a real Linux 6.18 kernel boots in the tab, compiled to
WebAssembly. It runs ordinary x86_64 programs. No server, no installation, works from `file://`.

The page is not in this repository, because GitHub takes no files of its size (177 MB). `./build.sh` makes it in a few minutes,
see [Building](#building).

**Needs** Chrome, Edge or another Chromium browser from version 137 on (or any browser with WebAssembly JSPI).

## What is in it

- A shell with the usual tools, vim, nano, mc, tmux, htop, git, curl, strace, Python 3.14 with pip, Lua, QuickJS, SQLite,
  a C compiler (tcc), nasm, binutils.
- `vpkg`, a package manager for about 20,000 programs from the Nix binary cache, with checked signatures:
  `vpkg search`, `vpkg install nodejs`, `vpkg run cowsay hello`.
- musl and glibc, so most x86_64 Linux binaries run as they are: `chmod +x` and go.
- **Windows programs**, 32 and 64-bit, through Wine: `wine setup.exe`, `./program.exe`, or from the desktop's menu.
- A desktop on the **Screen** tab (Xorg, and a window manager written for this), DOOM with sound, a framebuffer demo.
- Your changes are kept in the browser: about two seconds after a program wrote them, at once with `sync`, and when you leave
  the tab. *Save as HTML* writes a copy of the page with your machine inside.
- Files go in by drag and drop and out with `dl FILE`; *Preview* shows a web server that runs inside.

Type `tour` for a walk through it.

## How it works

    vesper.html
      page       terminals (xterm.js), screen, sound, files, storage           web/ui.js
      worker     the machine's hardware: clock, disks, network, framebuffer    web/machine.js, net.js, tls.js
        Linux    compiled for wasm64, lowered to 32-bit addressing             kernel/arch/wasm
          user   x86_64 processor: interpreter, and a translator to wasm       kernel/arch/wasm/emu

**The kernel is not emulated.** `arch/wasm` is a port of Linux like the ones for x86 or arm64: the scheduler, memory
management, file systems, network stack and drivers are native WebAssembly. Five small changes outside `arch/`
are in `kernel/generic.patch`. Every task has its own WebAssembly stack (JSPI), so the kernel can switch between them.
No tool chain links wasm kernels, so `tools/wlink.cc` does.

**User mode is x86_64.** The "processor" the kernel returns to is an emulator with an MMU that walks the kernel's own
page tables. It knows x86-64-v2 with x87, SSE4.2 and more, and 32-bit code inside 64-bit processes. Code that
runs often is translated to WebAssembly modules while it runs. Both halves are tested with random programs against a real
processor (`tests/emu`).

**The network** ends in the page. TCP from the guest is answered by a small stack in JavaScript, HTTP and HTTPS go out
through `fetch`. For HTTPS the page is a gateway with a certificate authority of its own, made new at every boot, that only
this machine trusts.

**Wine** is Alpine's package without debug symbols and without DLLs that have no use here (`distro/wine/drop`).
The work was underneath it: a 32-bit mode for the processor with segments, signals and `set_thread_area()`; caches
that survive the switch between Wine and its server; TLS 1.2 in the gateway, because Windows' own HTTPS functions do not offer
1.3. Its C: drive is made when the image is built, so there is nothing to set up. `tests/win` compares what Windows
programs print here with what they print on a real processor.

## Limits

- **Network:** a page may only read from sites that allow it (CORS). PyPI, npm, the Nix cache, jsDelivr and raw GitHub files
  do; many others, and `git clone` from GitHub, do not. Other TCP and UDP (ssh, for example) does not get out at all.
  A relay changes both, see below.
- **Speed:** hot loops run at 400 to 700 million x86 instructions per second on a current desktop, roughly 3 to 20 times slower than
  the processor itself. Big programs take a while to get going: `pip install numpy` takes about half a minute, the
  first `go build` about four.
- **Windows programs:** no 3D graphics (OpenGL, Vulkan, Direct3D), no .NET, no video codecs. The first start of Wine takes a few
  seconds, larger programs take longer. What does not run under Wine elsewhere does not run here either.
  Wine writes its registry to disk every 30 seconds; `wineserver -k` ends it and saves at once.
- One processor, no AVX, no 32-bit *Linux* programs, no kernel modules, no KVM.
- Memory: 768 MB by default, up to 3 GB.

## A real network

    sudo python3 tools/relay.py --nat

on a Linux computer gives machines an ordinary network: it hands out addresses, connects them with each other and with
that computer, and with `--nat` with the rest of the world. Paste the address it prints into *Machine > Network > Relay*.
The address contains a key; whoever has it is on your network. Whoever runs a relay can see its traffic. A page opened
from `https://` needs a `wss://` address, so put a TLS proxy in front; from `file://`, `ws://127.0.0.1` works.

## Building

    ./build.sh

downloads what is not written here (with checksums), builds and writes `vesper.html`. It needs Linux, about 6 GB of disk and:
clang, lld and llvm 18, g++, make, flex, bison, bc, cmake, ninja, python3, perl, dpkg, ar, curl, xz, patch and Node.js 24. Wine makes its C: drive in a
chroot, so run it as root or where user namespaces are allowed. `WINE=0 ./build.sh` leaves Wine out; the page is then half the size.

| | |
|---|---|
| `tools/kernel.sh`, `tools/kernel.sh emu` | rebuild the kernel, or only the emulator |
| `distro/build.sh` | rebuild the file system (`ZL=3` for a quick one) |
| `node tools/mkhtml.js OUT.html` | pack the page (`FAST=1` for a quick one) |
| `./run.sh -m 768 -i build/initrd.cpio -d build/root.sqfs -a vesper.ram --net 1 --in 'uname -a\npoweroff -f'` | boot in Node |
| `node tests/browser.js vesper.html STEP...` | drive the page in Chromium |
| `node tests/http.js vesper.html` | check the network gateway against a local web server |
| `tests/win/run.sh` | Windows programs, compared with a real processor |
| `node tests/tls.js` | the gateway's TLS against OpenSSL |
| `cd tests/emu; make; ../../build/emutest/diff 1`, `./r.sh 1 3000 all` | test the processor; `32all` instead of `all` for 32-bit code |

    kernel/   arch/wasm and the patch          web/      the page and the hardware
    distro/   packages, files, own programs    tools/    linker, packers, fetchers

## Where the rest comes from

Written for this: `arch/wasm` with the emulator, the linker, the page, the network gateway, init and services, `vpkg`,
the window manager `dusk`, DOOM's video and sound drivers, the build.

Taken from others, as binaries: the programs in the image are packages of **Alpine Linux** 3.25, **Wine** 11 (LGPL-2.1) among them; glibc and libstdc++ are
from **Debian** 13; what `vpkg` installs comes from **Nixpkgs** 25.11 (cache.nixos.org). DOOM is built from
**doomgeneric** (GPL-2.0) and plays the unmodified **shareware episode** of id Software. The terminal is **xterm.js** (MIT).
Licences are in `/usr/share/licenses` in the image, with a list of all packages, and the source of this project is
in `/usr/src/vesper`. Vesper's own code is GPL-2.0.
