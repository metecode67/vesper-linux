EMU = ../../kernel/arch/wasm/emu
OUT ?= ../../build/emutest
CC = clang-18
CFLAGS = -DX86_TEST -O2 -g -fno-math-errno -msse4.2 -Wno-everything -I$(EMU)
OBJS = $(addprefix $(OUT)/,interp.o decode.o sse.o fpu.o avx.o)
all: $(OUT)/diff
$(OUT)/%.o: $(EMU)/%.c $(wildcard $(EMU)/*.h)
	@mkdir -p $(OUT)
	$(CC) $(CFLAGS) -c $< -o $@
$(OUT)/diff: diff.c $(OBJS)
	$(CC) $(CFLAGS) -Wno-everything $^ -o $@ -lm

# translator vs interpreter, inside WebAssembly
WCFLAGS = --target=wasm32-unknown-unknown -ffreestanding -mbulk-memory -msign-ext -mnontrapping-fptoint -O2 -fno-math-errno -Wno-everything \
	-DJIT_THRESHOLD=2 -DJIT_CHECK -I$(EMU) -Ishim
WOBJS = $(addprefix $(OUT)/w-,interp.o decode.o sse.o fpu.o avx.o jit.o jit_insn.o int128.o)
$(OUT)/w-%.o: $(EMU)/%.c $(wildcard $(EMU)/*.h)
	$(CC) $(WCFLAGS) -c $< -o $@
$(OUT)/w-int128.o: $(EMU)/../lib/int128.c
	$(CC) $(WCFLAGS) -c $< -o $@
$(OUT)/jitdiff.wasm: jitdiff.c gen.h $(WOBJS)
	$(CC) $(WCFLAGS) -nostdlib -Wl,--no-entry -Wl,--growable-table -Wl,--export-table -Wl,--allow-undefined -Wl,-z,stack-size=1048576 jitdiff.c $(WOBJS) -o $@
jit: $(OUT)/jitdiff.wasm
