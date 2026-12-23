// SPDX-License-Identifier: GPL-2.0
/*
 * The graphics card: a virtio device whose other side is the page.  Linux' own
 * virtio-gpu driver does the rest, and Mesa's virgl driver in user space.
 *
 * There are no registers.  The host is told where the rings are, reads and
 * writes them in our memory, and works a queue off within host_gpu_notify().
 */
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/platform_device.h>
#include <linux/slab.h>
#include <linux/virtio.h>
#include <linux/virtio_config.h>
#include <linux/virtio_ids.h>
#include <linux/virtio_ring.h>
#include <uapi/linux/virtio_gpu.h>
#include <asm/wasm.h>

#define QUEUE 256

struct wgpu {
	struct virtio_device vdev;
	struct virtqueue *vq[2];
	u8 status;
};
static struct wgpu *gpu;

static bool wgpu_notify(struct virtqueue *vq)
{
	host_gpu_notify(vq->index);
	return true;
}
static irqreturn_t wgpu_irq(int irq, void *d)
{
	struct wgpu *g = d;
	int i;

	for (i = 0; i < 2; i++)
		if (g->vq[i])
			vring_interrupt(irq, g->vq[i]);
	return IRQ_HANDLED;
}
static void wgpu_get(struct virtio_device *vdev, unsigned int off, void *buf, unsigned int len)
{
	struct virtio_gpu_config c = { .num_capsets = cpu_to_le32(host_gpu_capsets()) };

	memcpy(buf, (u8 *)&c + off, len);
}
static void wgpu_set(struct virtio_device *vdev, unsigned int off, const void *buf, unsigned int len) { }
static u8 wgpu_get_status(struct virtio_device *vdev) { return container_of(vdev, struct wgpu, vdev)->status; }
static void wgpu_set_status(struct virtio_device *vdev, u8 s) { container_of(vdev, struct wgpu, vdev)->status = s; }
static void wgpu_reset(struct virtio_device *vdev)
{
	container_of(vdev, struct wgpu, vdev)->status = 0;
	host_gpu_queue(~0, 0, 0, 0, 0);
}
static u64 wgpu_features(struct virtio_device *vdev)
{
	return BIT_ULL(VIRTIO_F_VERSION_1) | BIT_ULL(VIRTIO_GPU_F_VIRGL) | BIT_ULL(VIRTIO_GPU_F_CONTEXT_INIT) | BIT_ULL(VIRTIO_RING_F_INDIRECT_DESC);
}
static int wgpu_finalize(struct virtio_device *vdev)
{
	vring_transport_features(vdev);
	return 0;
}
static const char *wgpu_bus_name(struct virtio_device *vdev) { return "page"; }
static void wgpu_del_vqs(struct virtio_device *vdev)
{
	struct wgpu *g = container_of(vdev, struct wgpu, vdev);
	int i;

	for (i = 0; i < 2; i++) {
		if (g->vq[i])
			vring_del_virtqueue(g->vq[i]);
		g->vq[i] = NULL;
	}
}
static int wgpu_find_vqs(struct virtio_device *vdev, unsigned int n, struct virtqueue *vqs[],
			 struct virtqueue_info info[], struct irq_affinity *desc)
{
	struct wgpu *g = container_of(vdev, struct wgpu, vdev);
	int i;

	for (i = 0; i < n && i < 2; i++) {
		struct virtqueue *q = vring_create_virtqueue(i, QUEUE, PAGE_SIZE, vdev, true, false, info[i].ctx,
							     wgpu_notify, info[i].callback, info[i].name);

		if (!q) {
			wgpu_del_vqs(vdev);
			return -ENOMEM;
		}
		g->vq[i] = vqs[i] = q;
		host_gpu_queue(i, virtqueue_get_vring_size(q), virtqueue_get_desc_addr(q), virtqueue_get_avail_addr(q), virtqueue_get_used_addr(q));
	}
	return 0;
}
static const struct virtio_config_ops wgpu_ops = {
	.get = wgpu_get, .set = wgpu_set, .get_status = wgpu_get_status, .set_status = wgpu_set_status,
	.reset = wgpu_reset, .find_vqs = wgpu_find_vqs, .del_vqs = wgpu_del_vqs,
	.get_features = wgpu_features, .finalize_features = wgpu_finalize, .bus_name = wgpu_bus_name,
};
static void wgpu_release(struct device *d) { }

static int __init wgpu_init(void)
{
	struct platform_device *p;
	int r;

	if (!host_gpu_capsets())
		return 0;
	p = platform_device_register_simple("page-gpu", -1, NULL, 0);
	gpu = kzalloc(sizeof(*gpu), GFP_KERNEL);
	if (IS_ERR(p) || !gpu)
		return -ENOMEM;
	dma_coerce_mask_and_coherent(&p->dev, DMA_BIT_MASK(64));
	gpu->vdev.dev.parent = &p->dev;
	gpu->vdev.dev.release = wgpu_release;
	gpu->vdev.id.device = VIRTIO_ID_GPU;
	gpu->vdev.id.vendor = 0x1af4;
	gpu->vdev.config = &wgpu_ops;
	r = request_irq(WIRQ_GPU, wgpu_irq, 0, "gpu", gpu);
	return r ?: register_virtio_device(&gpu->vdev);
}
device_initcall(wgpu_init);
