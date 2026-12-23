// SPDX-License-Identifier: GPL-2.0
/* eth0: Ethernet frames to and from the host's user-space network. */
#include <linux/etherdevice.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/netdevice.h>
#include <linux/skbuff.h>
#include <linux/slab.h>
#include <asm/wasm.h>

#define SLOTS 256
#define SLOT_SIZE 2048
#define RX_RAW BIT(31)	/* in len: from a real network, nobody has looked at the checksums */

struct net_ring {
	u32 head, tail, up, pad;
	struct { u32 len; u8 data[SLOT_SIZE - 4]; } slot[SLOTS];
};
static struct net_ring *ring;
struct wnet { struct napi_struct napi; u8 bounce[2048]; };

u32 WASM_EXPORT(wasm_net_ring)(void);
u32 WASM_EXPORT(wasm_net_ring)(void) { return A32(ring); }

static irqreturn_t wnet_irq(int irq, void *d)
{
	struct net_device *dev = d;

	napi_schedule(&((struct wnet *)netdev_priv(dev))->napi);
	return IRQ_HANDLED;
}

static int wnet_poll(struct napi_struct *napi, int budget)
{
	struct net_device *dev = napi->dev;
	int done = 0;

	while (done < budget && ring->tail != READ_ONCE(ring->head)) {
		u32 s = ring->tail % SLOTS, word = READ_ONCE(ring->slot[s].len);
		u32 len = min_t(u32, word & ~RX_RAW, SLOT_SIZE - 4);
		struct sk_buff *skb = napi_alloc_skb(napi, len);

		if (skb) {
			skb_put_data(skb, ring->slot[s].data, len);
			skb->protocol = eth_type_trans(skb, dev);
			if (!(word & RX_RAW))
				skb->ip_summed = CHECKSUM_UNNECESSARY;
			dev->stats.rx_packets++;
			dev->stats.rx_bytes += len;
			napi_gro_receive(napi, skb);
		} else {
			dev->stats.rx_dropped++;
		}
		WRITE_ONCE(ring->tail, ring->tail + 1);
		done++;
	}
	if (done < budget && napi_complete_done(napi, done) && ring->tail != READ_ONCE(ring->head))
		napi_schedule(napi);
	return done;
}

static netdev_tx_t wnet_xmit(struct sk_buff *skb, struct net_device *dev)
{
	struct wnet *w = netdev_priv(dev);
	const void *p;

	if (skb->ip_summed == CHECKSUM_PARTIAL && skb_checksum_help(skb)) {
		dev->stats.tx_dropped++;
		goto out;
	}
	p = skb->data;
	if (skb_is_nonlinear(skb)) {
		if (skb->len > sizeof(w->bounce) || skb_copy_bits(skb, 0, w->bounce, skb->len)) {
			dev->stats.tx_dropped++;
			goto out;
		}
		p = w->bounce;
	}
	host_net_tx(A32(p), skb->len);
	dev->stats.tx_packets++;
	dev->stats.tx_bytes += skb->len;
out:
	dev_consume_skb_any(skb);
	return NETDEV_TX_OK;
}

static int wnet_open(struct net_device *dev)
{
	napi_enable(&((struct wnet *)netdev_priv(dev))->napi);
	ring->tail = ring->head;
	ring->up = 1;
	netif_start_queue(dev);
	return 0;
}
static int wnet_stop(struct net_device *dev)
{
	ring->up = 0;
	netif_stop_queue(dev);
	napi_disable(&((struct wnet *)netdev_priv(dev))->napi);
	return 0;
}
static const struct net_device_ops wnet_ops = {
	.ndo_open = wnet_open, .ndo_stop = wnet_stop, .ndo_start_xmit = wnet_xmit,
	.ndo_validate_addr = eth_validate_addr, .ndo_set_mac_address = eth_mac_addr,
};

static int __init wnet_init(void)
{
	u8 mac[ETH_ALEN] = { 0x02, 0x76, 0x65 };	/* the rest must differ behind a relay */
	struct net_device *dev = alloc_etherdev(sizeof(struct wnet));
	struct wnet *w;
	int err;

	if (!dev)
		return -ENOMEM;
	ring = alloc_pages_exact(sizeof(*ring), GFP_KERNEL | __GFP_ZERO);
	if (!ring)
		return -ENOMEM;
	get_random_bytes(mac + 3, 3);
	w = netdev_priv(dev);
	dev->netdev_ops = &wnet_ops;
	dev->features |= NETIF_F_HW_CSUM | NETIF_F_SG | NETIF_F_HIGHDMA;
	dev->hw_features = dev->features;
	eth_hw_addr_set(dev, mac);
	netif_napi_add(dev, &w->napi, wnet_poll);
	strscpy(dev->name, "eth%d", IFNAMSIZ);
	err = register_netdev(dev);
	if (err)
		return err;
	return request_irq(WIRQ_NET, wnet_irq, 0, "eth0", dev);
}
device_initcall(wnet_init);
