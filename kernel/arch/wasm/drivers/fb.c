// SPDX-License-Identifier: GPL-2.0
/* /dev/fb0: memory the host copies to a canvas while it is visible. */
#include <linux/fb.h>
#include <linux/init.h>
#include <linux/mm.h>
#include <linux/platform_device.h>
#include <asm/wasm.h>

#define MAX_W 1920
#define MAX_H 1200

static u32 palette[16];
static int fb_w = 1024, fb_h = 768;

static int __init fb_size(char *s)
{
	sscanf(s, "%dx%d", &fb_w, &fb_h);
	fb_w = clamp(fb_w, 320, MAX_W) & ~7;
	fb_h = clamp(fb_h, 200, MAX_H);
	return 1;
}
__setup("fb=", fb_size);

static int wfb_check(struct fb_var_screeninfo *v, struct fb_info *info)
{
	if (v->xres < 160 || v->yres < 100 || v->xres * v->yres * 4 > info->fix.smem_len)
		return -EINVAL;
	v->xres &= ~7;
	v->xres_virtual = v->xres;
	v->yres_virtual = v->yres;
	v->xoffset = v->yoffset = 0;
	v->bits_per_pixel = 32;
	v->red = (struct fb_bitfield){ 16, 8, 0 };
	v->green = (struct fb_bitfield){ 8, 8, 0 };
	v->blue = (struct fb_bitfield){ 0, 8, 0 };
	v->transp = (struct fb_bitfield){ 24, 8, 0 };
	return 0;
}
static int wfb_set_par(struct fb_info *info)
{
	info->fix.line_length = info->var.xres * 4;
	host_fb_setup(A32(info->screen_buffer), info->var.xres, info->var.yres, info->fix.line_length);
	return 0;
}
static int wfb_setcolreg(unsigned int n, unsigned int r, unsigned int g, unsigned int b, unsigned int t, struct fb_info *info)
{
	if (n >= 16)
		return 1;
	palette[n] = (r >> 8) << 16 | (g >> 8) << 8 | b >> 8;
	return 0;
}
static int wfb_blank(int blank, struct fb_info *info) { return 0; }
static int wfb_mmap(struct fb_info *info, struct vm_area_struct *vma)
{
	return vm_iomap_memory(vma, info->fix.smem_start, info->fix.smem_len);
}
static const struct fb_ops wfb_ops = {
	.owner = THIS_MODULE,
	__FB_DEFAULT_SYSMEM_OPS_RDWR,
	__FB_DEFAULT_SYSMEM_OPS_DRAW,
	.fb_mmap = wfb_mmap,
	.fb_check_var = wfb_check,
	.fb_set_par = wfb_set_par,
	.fb_setcolreg = wfb_setcolreg,
	.fb_blank = wfb_blank,
};

static int __init wfb_init(void)
{
	struct platform_device *pd = platform_device_register_simple("canvas", -1, NULL, 0);
	unsigned long size = PAGE_ALIGN(max(fb_w * fb_h, 1024 * 768) * 4);
	struct fb_info *info;
	void *mem;
	int err;

	if (IS_ERR(pd))
		return PTR_ERR(pd);
	info = framebuffer_alloc(0, &pd->dev);
	mem = alloc_pages_exact(size, GFP_KERNEL | __GFP_ZERO);
	if (!info || !mem)
		return -ENOMEM;
	info->screen_buffer = mem;
	info->screen_size = size;
	strscpy(info->fix.id, "canvas", sizeof(info->fix.id));
	info->fix.smem_start = __pa(mem);
	info->fix.smem_len = size;
	info->fix.type = FB_TYPE_PACKED_PIXELS;
	info->fix.visual = FB_VISUAL_TRUECOLOR;
	info->fix.accel = FB_ACCEL_NONE;
	info->fbops = &wfb_ops;
	info->flags = FBINFO_VIRTFB;
	info->pseudo_palette = palette;
	info->var.xres = fb_w;
	info->var.yres = fb_h;
	info->var.activate = FB_ACTIVATE_NOW;
	info->var.width = info->var.height = -1;
	info->var.pixclock = 15385;
	info->var.left_margin = 160;
	info->var.right_margin = 24;
	info->var.upper_margin = 29;
	info->var.lower_margin = 3;
	info->var.hsync_len = 136;
	info->var.vsync_len = 6;
	wfb_check(&info->var, info);
	info->fix.line_length = info->var.xres * 4;
	err = fb_alloc_cmap(&info->cmap, 256, 0);
	if (!err)
		err = register_framebuffer(info);
	if (err)
		return err;
	wfb_set_par(info);
	fb_info(info, "canvas framebuffer, %dx%d\n", info->var.xres, info->var.yres);
	return 0;
}
device_initcall(wfb_init);
