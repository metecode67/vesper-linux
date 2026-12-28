# SPDX-License-Identifier: GPL-2.0
obj-y			:= console.o block.o hostctl.o pixels.o unpack.o
CFLAGS_pixels.o		:= -O2
obj-$(CONFIG_WASM_NET)	+= net.o
obj-$(CONFIG_WASM_FB)	+= fb.o
obj-$(CONFIG_WASM_INPUT)+= input.o
obj-$(CONFIG_WASM_SOUND)+= sound.o
obj-$(CONFIG_WASM_GPU)	+= gpu.o
obj-$(CONFIG_WASM_FOLDER)+= folder.o
