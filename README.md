# Vesper Linux

A Linux distribution in one HTML file. Open `vesper.html` and a real Linux 6.18 kernel boots in the tab, compiled to
WebAssembly. It runs ordinary x86_64 programs, for the terminal, Wayland, X11, Windows and Java, and puts their windows on a
desktop made of HTML. No server, no installation, works from `file://`.

**Try it: <https://metecode67.github.io/vesper-linux/>.** The page starts downloading immediately. The desktop is there after about 7 MB,
and the rest of the 238 MB loads in the background and stays in the browser, piece by piece. After that it starts without a connection, too.

New installations use the public Wisp relay at `wss://wisp.mercurywork.shop/`. Its operator can see destinations and unencrypted traffic.
To turn it off, choose *None* in *Settings > Network*. You can also [run your own relay](#a-real-network).

The single file is not in this repository, because GitHub takes no files of its size (278 MB). *Settings > Save and load > Save as HTML* on that
site makes one, or `./build.sh`, the first time in about 25 minutes, see [Building](#building).

**Needs** Chrome, Edge or another Chromium browser from version 137 on, or a Firefox with WebAssembly JSPI (162 has it). Processors without SIMD for WebAssembly
(before SSE 4.1) will do, too.

## What is in it

- **A desktop** in the page itself, simple and in the manner of LXDE: a panel with a start menu, two workspaces and the open windows,
  windows that snap, light and dark. It works with a mouse, with the keyboard alone (*Settings > Keyboard* has the list), and with fingers on phones and tablets, where a row of
  keys above the screen's keyboard has what that lacks. Windows, menus and terminals have names and texts for screen readers.
- **Terminals** with tabs, search and colours. `help` lists by topic what one can do, with commands to copy. Much output waits for the page, so Ctrl+C always works.
- **A text editor** with tabs, colours for 32 languages, find and replace, and undo without an end. It keeps encodings and line ends as they are, and unsaved text over a closed page.
- **A media player** and a picture viewer: the browser plays what it knows, at its full speed; long films come in pieces.
- **Wayland and X11 programs** open as windows of that desktop, with popups, clipboard, drag and drop, pointer lock and the
  keyboard layout of your computer. There is no screen in a window: each surface of a program is an element of the page.
- **3D graphics** on the graphics card of your computer: OpenGL 3.3 and OpenGL ES 3 for Linux programs, Direct3D 9 to 11 for Windows programs.
- **The running machine can be saved**, not only its disk: as a file that goes on in another browser, or asleep in this one, with all programs and
  windows where they were. *Settings > Save and load*, or *Sleep* in the menu.
- **A file manager** like PCManFM: icons, thumbnails or a detailed list, places at the side, tabs, copy, move and link by drag and drop, trash, bulk rename,
  properties and permissions, archives, search in names and texts, "open with", folders that update themselves. Copying, uploads and archives show their progress and can be stopped,
  Ctrl+Z takes back nearly everything, and folders with 10,000 files open at once. Drop files and folders on it to bring them in.
- **Folders of your computer**: *Settings > Folders*, or drop one there, and it is `/mnt/NAME` for all programs: `git`, compilers, Windows programs, the file manager. Only the folder that you
  choose, and only for reading unless you tick that programs may change it. Chrome and Edge can also write; Firefox can only read what was there when you chose it.
- **Sound** of any number of programs at the same time, without gaps while the machine is busy, with ALSA and PulseAudio. The panel has a volume and a mute button.
- **Java**: OpenJDK 25 with `javac`, `jshell` and Swing. `java -jar program.jar`, or a double-click.
- **Minecraft 1.8.9**, singleplayer without signing in: `minecraft`, or *Play* in the menu. The game is Mojang's and not in here. The first
  start gets it from Mojang's servers, which web pages may read, and you need to have bought it. See [How it works](#how-it-works).
- **Windows programs**, 32 and 64-bit, through Wine: `wine setup.exe`, `./program.exe`, or a double-click. If one cannot start, Vesper says why (a missing library, .NET,
  a DOS program, a download that is cut off). *Windows Programs* in the menu shows what is installed and running, with settings for each.
- **WebView2** for those that show web pages: `webview2 install`, or *Software*, gets Microsoft's runtime (295 MB, under Microsoft's licence).
- **AppImages**: a double-click, `./program.AppImage`, or *Add to the menu* in the file manager.
- **A web browser**: *Web* shows most sites, with films, music, modules, workers and WebSockets, and the servers that run in the machine. For the others there is Chromium in *Software*. See
  [A real network](#a-real-network).
- A shell with the usual tools, vim, nano, mc, tmux, htop, git, curl, strace, Python 3.14 with pip, Lua, QuickJS, SQLite,
  a C compiler (tcc), nasm, binutils.
- **Software**: a window with programs by kind, a search through about 20,000 from the Nix binary cache, their sizes and home pages, updates,
  your AppImages, and `.apk`, `.exe` and other files to add; on the command line `vpkg search`, `vpkg install nodejs`, `vpkg run cowsay hello`. All signatures are checked, and graphical programs appear in the menu.
  Installing needs no relay, goes on where a connection broke, and can be cancelled. LibreOffice, GIMP, Inkscape, Emacs, SuperTuxKart and many others were tried. Fonts for emoji and for Asian writing are there, too.
- musl and glibc, with the X11, Wayland, sound and OpenGL libraries that programs from elsewhere expect, so most x86_64 Linux binaries run
  as they are: `chmod +x` and go. That includes programs for newer processors (x86-64-v3: AVX2, FMA, BMI; `v3 PROGRAM` for those that ask first), and 32-bit ones (i386).
- **A system monitor** with graphs of processor, memory and network, to end programs that went wrong. Notifications of programs
  (D-Bus, `notify-send`). DOOM with sound, and a framebuffer demo.
- **4 GB of memory and a 10 GB disk by default.** Vesper uses memory on demand and grows the disk as needed. You can set both sizes manually in *Settings > Machine*.
- Your changes are kept in the browser: about two seconds after a program wrote them, at once with `sync`, and when you leave
  the tab. *Save as HTML* writes a copy of the page with your machine inside, with the programs that are open if you want.

Type `tour` for a walk through it.

## How it works

    vesper.html
      page       desktop, windows, files, terminals (xterm.js), sound          web/desk.js, files.js, guest.js, ...
      worker     the machine's hardware: clock, disks, network, windows        web/machine.js, disk.js, net.js, ...
        Linux    compiled for wasm64, lowered to 32-bit addressing             kernel/arch/wasm
          user   x86_64 processor: interpreter, and a translator to wasm       kernel/arch/wasm/emu
            dusk, filesd, vesperd      speak for the machine with the page     distro/src

**It starts before it has arrived.** The page's code comes first in the file, then the kernel, then the image with all programs in pieces of
450 KB: first the end, with its table of contents, and the files that every start reads (`distro/start.list`). The machine runs as soon as
those are there, and waits only for a piece that is still to come. On the website it fetches what it needs at once, while the rest is loading
(`web/system.js`). So the desktop is there after a second or two. What has come stays in the browser piece by piece (`web/site.js`), at most in half of the room that the browser gives the page,
and a service worker (`web/sw.js`) shows the page when the server cannot be reached at all. Whatever the server answers comes first.

**The kernel is not emulated.** `arch/wasm` is a port of Linux like the ones for x86 or arm64: the scheduler, memory
management, file systems, network stack and drivers are native WebAssembly. Ten small changes outside `arch/`
are in `kernel/generic.patch`. Every task has its own WebAssembly stack (JSPI), so the kernel can switch between them.
No tool chain links wasm kernels, so `tools/wlink.cc` does.

**User mode is x86_64.** The "processor" the kernel returns to is an emulator with an MMU that walks the kernel's own
page tables. It knows x86-64-v3, that is x87, SSE4.2, AVX2, FMA and BMI, 32-bit programs, and 32-bit code inside 64-bit processes. CPUID tells programs only of x86-64-v2:
WebAssembly's registers have 128 bits, so a 256-bit instruction is two of them, and many programs that can choose are faster with SSE.
`v3 PROGRAM` tells one program (and what it starts) of the rest, `vesper.cpu=v3` on the kernel's command line tells all.
Code that runs often is translated to WebAssembly modules while it runs, the x87 too: within a block its registers are f64 locals, and what no double can hold is calculated in integers. Programs that change their code, as Java does all the time, lose
only the translations of the 16 bytes they touched. Both halves are tested with random programs against a real
processor (`tests/emu`).

The emulator translates a block after 3,000 visits, includes neighbouring blocks seen at least 300 times, and starts with a limit of 800 instructions per region. What it translates first leaves out what other
regions have already, so the browser has less to compile while a program starts; a region that then keeps leaving is translated again, with more in it. To compare with other settings, add `jit=3000,100,1600` to the
kernel command line in *Settings > Machine* and restart the guest. A saved session keeps its settings.

**The desktop** is the page. In the machine runs `dusk`, a Wayland compositor on wlroots that has no screen and draws nothing: it
hands the pixels of every surface to the page through `/dev/hostwin`, where the browser puts them together, and gets keys and
pointer back. On browsers with WebAssembly SIMD, the kernel processes up to sixteen opaque pixels at a time
for software windows. It converts translucent pixels in groups of four, preserving the original rounding and clearing
fully transparent pixels. The page builder generates the extra instructions from the linked kernel's function layout
(`kernel/arch/wasm/drivers/pixels-simd.js`). The worker selects them while decompressing the kernel. The original
converter handles short tails and older processors. X11 programs come through Xwayland, which starts with the first of them. The file manager is HTML, too (`web/files.js`, `jobs.js`), and
asks `filesd` in the machine through `/dev/hostfiles`. Their protocols are described at the top of `distro/src/dusk.c` and `filesd.c`.

**Terminals** are a tty driver of the kernel (`arch/wasm/drivers/console.c`): the page says how much it has drawn, and a program that is 256 KB ahead of that sleeps.

**Folders of the computer** are the file system `hostfolder` (`arch/wasm/drivers/folder.c`): the kernel's own FUSE, with the page at the other end (`web/folder.js`). What a program writes goes to the
computer when the last one that has the file open closes it, or with `fsync()`: the browser writes a second file and puts it into the place of the first, so a file is as it was before or complete, never half.
If it was changed on the computer meanwhile, what the program wrote, and only that, goes over what is there now.

**Sound** goes past the page. The kernel's card (`arch/wasm/drivers/sound.c`) has 32 streams. `web/soundcard.js` in the worker keeps a clock for each, 12 to 60 ms ahead of the loudspeakers,
and `web/mixer.js` runs in the browser's sound thread and adds them up. `soundd` (`distro/src/soundd.c`) speaks PulseAudio's protocol; it starts with the first program that connects, and each
stream of a program becomes one of the card's.

**3D graphics** need no driver of ours in the machine: the kernel sees a virtio graphics card (its own `virtio-gpu` driver, with
`arch/wasm/drivers/gpu.c` as the bus), and Mesa speaks to it with its driver for virtual machines, virgl. The card is `web/gpu.js`: it carries
out Mesa's command stream with WebGL 2 and translates its shaders from TGSI to GLSL (`web/tgsi.js`). Pictures go from there to the windows
without a copy. When a program updates a buffer, the renderer remembers up to eight changed ranges, so it uploads just the
affected texels and repacks only the affected vertices. The emulated GPU copies scattered vertex and index data
directly into its buffers. State is compared as numbers, and of a program's constants only those that changed are passed on.

The renderer joins adjacent lists of complete triangles, lines or points, including indexed meshes. It checks
index data for WebGL restart markers before joining and repeats the check after a write. Strips, fans and incomplete
primitives keep their original boundaries. Where available, `WEBGL_multi_draw` submits separate ranges together. Between two
batches constants, the place of vertices and indices and pictures of the same format may change without the state being looked at again.
Transform feedback, or a picture that is drawn to and read from, ends such a run.

Transform feedback, blending with two colours (where the browser has `WEBGL_blend_func_extended`) and `noperspective` work as in OpenGL 3.3.
Direct3D is Wine's translation to OpenGL. `tests/gl` draws some 400 small pictures and compares them with those
of Mesa on a real processor.

**Checking game performance.** Hover over the load meter or click it and look under *Processor* in System Monitor.
The FPS counter measures frames sent to the busiest WebGL window each second. The browser can display fewer frames,
and another active window can take the lead. *Software 3D* means WebGL 2 is off or unavailable.
To compare game settings, use the same scene and window size. If reducing the resolution helps, try a smaller game window.

**Saving the running machine** means copying its memory, but the WebAssembly stacks of its tasks cannot be copied. So the kernel's own freezer
first brings every program to the way back to user mode, and its threads into their main loops, where they can start again on an
empty stack (`arch/wasm/kernel/state.c`). In a loaded machine all of them do that once, and go on. The graphics card, the
certificate of the gateway and the windows of the page are saved as well (`web/gpu.js`, `worker.js`, `state.js`).

**The network** uses a small TCP stack in JavaScript. The page fetches HTTPS from selected package sites directly.
With Wisp turned off, it also tries to fetch other HTTP and HTTPS requests itself. For these HTTPS requests the page is a
gateway with a certificate authority of its own, made new at every boot, that only this machine trusts. It prefers ChaCha20-Poly1305 (`web/chacha.c`), which costs the emulated processor a fraction of AES.
When the relay is down, full or refuses a site, the page fetches web sites itself; what was asked and may be asked twice goes out again.

**The Wisp relay** opens TCP and UDP connections for the page through one WebSocket (Wisp version 1).
The relay can be public or run on your computer. Encrypted connections stay encrypted from the program in the machine to the site. *Web* is a window of the page:
`webd` in the machine loads what it shows with libcurl, keeps the cookies and checks what a site may read from another, and the page shows it in a
frame without any rights of its own (`web/browser.js`, `distro/src/webd.c`). A page's frame belongs to no site: it can reach neither Vesper nor another page. Apart from https addresses with the
usual port everything it loads goes through the machine, where Vesper decides, and servers in the machine and in private networks are closed to pages from outside.

**Memory on demand** reserves up to 4 GB. One 4 KiB page at the top stays outside the 32-bit boot size field. The kernel initially releases 512 MB to its allocator and adds more as programs need it
(`arch/wasm/mm/grow.c`). What it has not given out was never touched, so the browser has no memory behind it. The disk grows while it is mounted.

**The disks** never stop the machine. What the browser has to fetch from its storage or from the network, or has no room for yet, the block driver (`arch/wasm/drivers/block.c`) hands to the page, and an interrupt
tells when it is done. A flush is answered when all that was written before it is stored, in one step (`web/disk.js`), so a closed tab or a killed browser leaves a disk that its journal can repair.

**AppImages** are a small program with a file system behind it. `binfmt_misc` hands them to `appimage`, and the kernel mounts that file system where it is,
without FUSE. Programs built on Chromium are told that there is one processor.

**WebView2** expects DirectComposition, which Wine does not have; `distro/wine/dcomp.cpp` is as much of it as the runtime uses.

**Wine** is Alpine's package without debug symbols and without DLLs that have no use here (`distro/wine/drop`).
The work was underneath it: a 32-bit mode for the processor with segments, signals and `set_thread_area()`; caches
that survive the switch between Wine and its server; the kernel's `ntsync`; TLS 1.2 in the gateway, because Windows' own HTTPS
functions do not offer 1.3. Its C: drive is made when the image is built, so there is nothing to set up. A tiny program, `distro/wine/keep.c`,
keeps Wine's desktop alive between programs, which makes the next one open in under a second. `tests/win` compares
what Windows programs print here with what they print on a real processor.

**Installing** uses what the browser has and the machine has not: more processors. `vpkg` asks `/dev/unpack` (`arch/wasm/drivers/unpack.c`)
for its packages, and workers of the page load, unpack and hash several at the same time (`web/unpack.js`), so all that is left to do inside
is to write files. Every description carries the signature of cache.nixos.org, which `vpkg` checks in the machine, and every archive the SHA-256 that the description names. Parts that
nothing in Vesper can use, such as drivers for graphics cards, are left out (`vpkg install --all NAME` leaves nothing out).
Without the page, the kernel unpacks, which is still four times as fast as a program could.

**Java** is Alpine's OpenJDK, cut down with `jlink` when the image is built, with archives of loaded classes that make it start
sooner (`distro/java`). It uses only the first of its two compilers, because the second takes longer here than it saves;
`-XX:TieredStopAtLevel=4` turns it on for programs that compute for minutes.

**Minecraft** 1.8.9 runs on this Java. Of what it consists of, web pages may read only the game and its server from Mojang, not the libraries.
But the server has nearly all of these inside, and the others are free software and in the image: LWJGL, a sound library, ICU, JOpt. The launcher
(`distro/minecraft/minecraft`) takes the signature off its local copy, which Java would check for each class, and changes a few numbers in it, as
mods do: 49 chunks around the starting point instead of 625, animals up to 4 chunks away instead of 8, saving every five minutes. `minecraft
--original` leaves them as they are. On GitHub's computers, without a graphics card, it draws
4 to 26 pictures per second at a view distance of 3 chunks on GitHub's computers, which have no graphics card, depending on the world and the computer: 1.5 to 3 times as many as version 3.0 in the same world. *Sleep* in the menu of Vesper
keeps the running game: it is back two seconds after waking.
Sounds may not be read by web pages: they come from the `assets` folder of your own `.minecraft`, or through the relay.

## Limits

- **Network:** the public relay may be unavailable or limit connections. Web sites that allow it are then fetched by the page. Without a relay, the page can read only sites that allow it
  (CORS), including PyPI, npm, the Nix cache, jsDelivr and raw GitHub files. Other traffic, including SSH, needs a relay.
- **Web** has no service workers, stored databases or shared workers, and letters from a page's own site are often missing. Frames inside a page are loaded by your own browser, with its rules.
  Chromium shows all sites but is slow: on a server's processor with 2.1 GHz it needs about
  15 seconds to the first simple page and more than 20 for a large one. Firefox ESR (`apk add firefox-esr`) works and takes three times as long.
- **WebView2** needs 1 GB of memory and 20 to 30 seconds for the first program. Pages in it are drawn by the processor.
- **AppImages** built on Electron start slowly, too: an editor took 50 seconds. Others are up in a second or two.
- **Speed:** hot loops run at 400 to 700 million x86 instructions per second on a current desktop, roughly 3 to 20 times slower than
  the processor itself. Programs with windows take one to five seconds to appear, and big ones longer, GIMP over a minute the first time:
  `pip install numpy` about half a minute, the first `go build` about four.
- **3D graphics:** no Vulkan and no Direct3D 12, because WebGL has no compute shaders; no OpenGL beyond 3.3, no geometry shaders,
  no tessellation. A program that computes a lot for every picture is slowed down by the processor, not by the graphics card.
  Where the browser draws without a graphics card, *Settings > Machine* says so, and 3D is slow. Without any WebGL 2 the emulated
  processor draws, about one picture per second: enough for programs to start, not for games.
- **Saved states** go on only in the very same build of Vesper, because kernel and programs are in the middle of their work; the disk inside can
  be used in any version. Connections to the outside are cut. Stencil buffers of programs start empty.
- **Large programs:** Firefox with everything it wants from Nixpkgs takes 10.6 GB on the disk. It has not been tried. Blender needs OpenGL 4.3.
- **Windows programs:** no .NET, no video codecs. What does not run under Wine elsewhere does not run here either.
  Wine writes its registry to disk every 30 seconds; `wineserver -k` ends it and saves at once.
- **Sound:** no microphone, and no PipeWire protocol; programs for PipeWire that can also speak PulseAudio or ALSA do so.
- **32-bit Linux programs** find glibc, libstdc++ and zlib; other libraries have to be put into `/lib/i386-linux-gnu`.
- **Folders of your computer** hold no links, devices or owners, and `chmod` lasts as long as the folder is connected. After a start they have to be chosen again. A log that a program keeps open appears on
  the computer when it is closed.
- **Phones:** tried in Chromium that pretends to be one, not on a real one. The limit is the memory that a browser gives a page there. A screen reader cannot read what Linux and Windows programs draw.
- One processor, no AVX-512, AES or SHA instructions, no kernel modules, no KVM.
- Automatic mode tries 4 GB of memory, stepping down by 512 MB if allocation fails. Storage starts at 10 GB and can grow to 64 GB. The browser may
  allow the page less than that: Firefox gives a site a tenth of the disk, or half of it if you agree when it asks. *Settings > Save and load > Wipe all storage* removes everything Vesper keeps in the browser.

## A real network

*Settings > Network > Relay* is a choice between the public relay, one of your own, and none. Above it stands whether there is a connection, and why not. The browser remembers the choice
across restarts, and an address that an older version saved. An Ethernet relay takes precedence when configured.

To run your own relay, choose *A relay of my own*, save `wisp.py` there and run

    python3 wisp.py

on Windows, macOS or Linux. The program (`tools/wisp.py`) only needs Python and runs without administrator rights.
Paste the address it prints into the field.
Then `git clone`, `ssh`, all sites in *Web*, Chromium and WebView2 work. The address contains a key: whoever has it can use your connection. The program
listens only to your own computer unless you say `--listen`, and does not let Vesper into your home network unless you say `--lan`. Even then no site on the internet can lead there under its own name:
allowed are addresses and local names (`nas`, `nas.local`, `git.home.arpa`), any other name takes `--name git.example.com=10.1.2.3`. If port 8771 is taken, `--listen 127.0.0.1:8772` takes another.

    sudo python3 tools/relay.py --nat

on a Linux computer is the other kind: it gives machines addresses and connects them with each other and with that computer like network cards, and with
`--nat` with the rest of the world. Paste its address into *Settings > Network*, too. Whoever runs a relay can see its traffic. A page opened
from `https://` needs a `wss://` address for another computer, so put a TLS proxy in front; `ws://127.0.0.1` works everywhere.

## Building

    git clone --single-branch --filter=blob:none --sparse https://github.com/metecode67/vesper-linux
    cd vesper-linux
    git sparse-checkout set distro kernel tests tools web
    ./build.sh

This checkout skips the 238 MB of published machine files. The build fetches dependencies and writes `vesper.html`.
It needs Linux on x86_64, about 9 GB of disk and the following tools.
clang, lld and llvm 18, g++, make, flex, bison, bc, cmake, ninja, python3, perl, dpkg, ar, curl, xz, patch, openssl and Node.js 24. Wine makes its
C: drive and Java its image in a chroot, so run it as root or where user namespaces are allowed. `WINE=0` leaves Wine out,
`JAVA=0` leaves Java out: `WINE=0 JAVA=0 ./build.sh`. `MINECRAFT=0` leaves out the libraries for it.

Sources have fixed versions and checksums. The packages of Alpine and Debian are the newest of their releases, checked against the
checksums in their lists, Alpine's list by its signature; so two builds some weeks apart differ a little.

| | |
|---|---|
| `tools/kernel.sh`, `tools/kernel.sh emu` | rebuild the kernel, or only the emulator |
| `distro/build.sh` | rebuild the file system (`ZL=3` for a quick one) |
| `node tools/mkhtml.js OUT.html` | pack the page (`FAST=1` for a quick one) |
| `SITE=1 node tools/mkhtml.js build/site` | pack the web version with its machine files for [GitHub Pages](#github-pages) |
| `./run.sh -m 1024 -i build/initrd.cpio -d build/root.sqfs -a vesper.ram --net 1 --in 'uname -a\npoweroff -f'` | boot in Node |
| `node tests/desktop.js vesper.html` or a URL | the desktop, the file manager, and Wayland, X11, Windows and Java programs in Chromium; with `OLD=1` as on a processor without SIMD |
| `node tests/browser.js vesper.html STEP...` | drive the page in Chromium |
| `node tests/web.js vesper.html`, `node tests/wisp.js` | the web browser with two sites and a server in the machine; the relay |
| `node tests/statepage.js vesper.html` or a URL | programs of all kinds, saved with the machine, loaded in another browser, put to sleep and woken |
| `node tests/files.js`, `editor.js`, `terminal.js`, `web.js`, `websites.js`, `windows.js`, `software.js`, `linux32.js` and the page | these parts in Chromium, with their times |
| `node tests/touch.js vesper.html`, `node tests/small.js vesper.html` | the desktop with fingers and with the keyboard alone, names and contrast; each window on a phone and a tablet |
| `node tests/start.js`, `node tests/starttime.js` | the form for a website: little room, closed tabs, a new version, no connection; how long until the desktop is there |
| `node tests/share.js`, `node tests/folder.js vesper.html` | folders of the computer, in Node and in Chromium |
| `node tests/card.js`, `node tests/sound.js vesper.html` | sound in Node and in Chromium: is what reaches the loudspeakers the right tone, and whole |
| `node tests/network.js vesper.html`, `node tests/netguest.js` | the network with a relay that comes and goes, in Chromium and in Node |
| `node tests/tty.js`, `node tests/filesd.js`, `node tests/avx.js`, `tests/linux32/run.sh` | terminals, the file service, programs for x86-64-v3 and for i386, without a browser |
| `node tests/state.js` | the same without a browser, three times in a row: timers, signals, pipes, stopped jobs, a server |
| `node tests/gl/run.js vesper.html` | OpenGL on the page's graphics card, compared with Mesa on a real processor |
| `node tests/gl/host.js`, `node tests/gl/bench.js` | the same card in Node with this computer's Mesa, in seconds; what a draw costs, from recorded programs |
| `node tests/graphics.js` | check WebGL commands, texture uploads, vertex formats and framebuffer updates without a browser |
| `node --test tests/machine.js` | exercise console, input, desktop and network queues, JIT slots and the snapshot bitmap |
| `node tests/kernel-pixels.js [vmlinux.wasm] [--bench]` | compare both kernel pixel converters, including partially transparent rows and uneven widths. Requires WebAssembly SIMD and a built kernel |
| `node --expose-gc tests/scene.js [pairs] [vmlinux.wasm]` | compare JIT settings in a booted guest against a native checksum for 120 simulated frames. Measures CPU work only. Requires Linux x86-64, GCC with static libc, Python 3 and a built kernel |
| `node tests/graphics.js --bench [path/to/web]` | measure CPU time for draw preparation and screen updates with simulated WebGL calls |
| `node tests/frames.js web indexed` | render 960 moving blocks at 640×360 in Chromium with Playwright. Use `arrays` for the same image without indices or `objects` for separate transforms. Reports offscreen FPS, frame times and a pixel checksum. Excludes guest execution and display refresh. Set `HEADED=1` for a visible browser. With a page (`tests/frames.js vesper.html`): all scenes against the published version |
| `node tests/runtime.js` | check the HTML encoding, disk reads and writes, and network packets without a build |
| `node --expose-gc tests/perf.js [path/to/web]` | local timings for decoding, disk I/O, directory dates, software search and HTTP uploads, without a build |
| `node tests/disk.js SEED`, `node tests/plug.js SEED`, `node tests/kept.js vesper.html` | the kept disk against a plain array, with a store that fails now and then; the plug is pulled while files are written; a disk of the published version, a killed browser, no more room |
| `node tests/http.js vesper.html` | check the network gateway against a local web server |
| `node tests/appimage.js vesper.html` | makes small AppImages and runs them |
| `node tests/minecraft.js vesper.html` | gets Minecraft as its launcher does, makes a world, counts pictures per second, looks around, walks, saves |
| `tests/win/run.sh`, `tests/java/run.sh` | Windows and Java programs, compared with a real processor |
| `tests/win/3d.js` | Direct3D and OpenGL under Wine with a new disk, with one from an old version, and without WebGL |
| `node tests/tls.js` | the gateway's TLS against OpenSSL |
| `tests/kernel/run.sh` | thousands of programs that end while others look at them, which once made the kernel hang |
| `tests/guest/*.c` | memory mappings, processes and changing code, which files a start reads, and a program that plays sound as SDL 3 does, to be run inside |
| `cd tests/emu; make; ../../build/emutest/diff 1`, `./r.sh 1 3000 all` | test the processor; `32all` instead of `all` for 32-bit code, `avx` and `calls` for these, `NOSIMD=1` for old processors |

The tests in Chromium need Playwright. GitHub runs the most important ones for each change (`.github/workflows/test.yml`); a line such as `[test: web, files]` in the message of the
newest commit of a branch chooses others.

    kernel/   arch/wasm and the patch          web/      the page and the hardware
    distro/   packages, files, own programs    tools/    linker, packers, fetchers

## GitHub Pages

GitHub Pages serves the root of `main`. After building, run `SITE=1 node tools/mkhtml.js build/site` into a fresh
directory. Test it with `python3 -m http.server 8000 -d build/site` and open <http://localhost:8000/>.
Publish `index.html`, `sw.js` and the matching `machine/` files together at the root of `main` and mirror them on `gh-pages`. (`sw.js` starts the page when there is no connection. To take that back, publish an `sw.js` with only
the line behind `off:` in `web/sw.js`.)
For a sparse checkout, run `git sparse-checkout add machine` before updating the files.
Keep `.nojekyll` on `gh-pages` only. On `main`, `_config.yml` keeps the sources out of the published site.

## Where the rest comes from

Written for this: `arch/wasm` with the emulator, the linker, the page with its desktop and file manager, the network gateway and the relay, the web browser, init and
services, `vpkg`, the compositor `dusk`, the graphics card, the mouse pointers, DOOM's video and sound drivers, the build.

Taken from others: the programs in the image are packages of **Alpine Linux** 3.25, **Wine** 11 (LGPL-2.1), **Xwayland** (MIT) and
**OpenJDK** 25 (GPL-2.0 with the Classpath Exception) among them; glibc, libstdc++ and the libraries for programs that need them are
from **Debian** 13; what `vpkg` installs comes from **Nixpkgs** 25.11 (cache.nixos.org). `dusk` is built with
**wlroots** 0.20 (MIT), OpenGL is **Mesa** 26.3 (MIT). DOOM is built from
**doomgeneric** (GPL-2.0) and plays the unmodified **shareware episode** of id Software. The terminal is **xterm.js** (MIT).
Licences are in `/usr/share/licenses` in the image, with a list of all packages, and the source of this project is
in `/usr/src/vesper`. Vesper's own code is GPL-2.0.
