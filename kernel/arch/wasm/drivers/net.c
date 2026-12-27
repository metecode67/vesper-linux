// SPDX-License-Identifier: GPL-2.0
/*
 * eth0: Ethernet frames to and from the host's user-space network.
 *
 * The network stack in the page needs no checksums and no small packets, so a TCP segment travels as one frame of up to
 * 64 KiB in both directions, as between a virtual machine and its host elsewhere.  Programs see an ordinary card with an
 * MTU of 1500.  Behind an Ethernet relay there are real cards; then the frames are as long as they say.
 */
#include <linux/etherdevice.h>
#include <linux/init.h>
#include <linux/interrupt.h>
#include <linux/ip.h>
#include <linux/netdevice.h>
#include <linux/skbuff.h>
#include <linux/slab.h>
#include <linux/tcp.h>
#include <asm/wasm.h>

#define RING SZ_1M		/* bytes; web/machine.js knows this, too */
#define MOST (ETH_HLEN + SZ_64K)	/* the longest frame */
#define SKIP U32_MAX		/* in place of a length: the next frame is at the beginning of the ring */

/* Frames for us: each a word with the length, then the bytes, in one piece and padded to a word.  head and tail count bytes. */
struct net_ring {
	u32 head, tail, up;
	u32 raw;	/* the frames come from a real network: nobody has looked at the checksums, and none may be long */
	u8 data[RING];
};
static struct net_ring *ring;
struct wnet { struct napi_struct napi; u8 *bounce; };

u32 WASM_EXPORT(wasm_net_ring)(void);
u32 WASM_EXPORT(wasm_net_ring)(void) { return A32(ring); }

static irqreturn_t wnet_irq(int irq, void *d)
{
	struct net_device *dev = d;

	napi_schedule(&((struct wnet *)netdev_priv(dev))->napi);
	return IRQ_HANDLED;
}

/* A long segment: the headers in front, the rest in pages of its own, so that TCP can pass them on without a copy. */
static struct sk_buff *wnet_long(struct napi_struct *napi, const u8 *p, u32 len)
{
	const struct iphdr *ip = (const void *)(p + ETH_HLEN);
	const struct tcphdr *th = (const void *)((const u8 *)ip + ip->ihl * 4);
	u32 head = ETH_HLEN + ip->ihl * 4 + th->doff * 4, mss = napi->dev->mtu - 40;
	struct sk_buff *skb;
	int i;

	if (ip->version != 4 || ip->protocol != IPPROTO_TCP || head >= len)
		return NULL;
	skb = napi_alloc_skb(napi, head);
	if (!skb)
		return NULL;
	skb_put_data(skb, p, head);
	for (p += head, len -= head, i = 0; len; i++) {
		int order = min(get_order(len), 3);
		struct page *page = i < MAX_SKB_FRAGS ? alloc_pages(GFP_ATOMIC | __GFP_NOWARN | __GFP_COMP | __GFP_NORETRY, order) : NULL;
		u32 n;

		if (!page && order && i < MAX_SKB_FRAGS)
			page = alloc_page(GFP_ATOMIC | __GFP_NOWARN), order = 0;
		if (!page) {
			kfree_skb(skb);
			return NULL;
		}
		n = min_t(u32, len, PAGE_SIZE << order);
		memcpy(page_address(page), p, n);
		skb_add_rx_frag(skb, i, page, 0, n, PAGE_SIZE << order);
		p += n;
		len -= n;
	}
	if (skb->len - head > mss) {
		skb_shinfo(skb)->gso_size = mss;
		skb_shinfo(skb)->gso_segs = DIV_ROUND_UP(skb->len - head, mss);
		skb_shinfo(skb)->gso_type = SKB_GSO_TCPV4;
	}
	return skb;
}

static int wnet_poll(struct napi_struct *napi, int budget)
{
	struct net_device *dev = napi->dev;
	int done = 0;

	while (done < budget && ring->tail != READ_ONCE(ring->head)) {
		const u8 *p = ring->data + ring->tail % RING;
		u32 len = *(const u32 *)p;
		struct sk_buff *skb;

		if (len == SKIP) {
			WRITE_ONCE(ring->tail, round_up(ring->tail, RING));
			continue;
		}
		p += 4;
		skb = len > ETH_FRAME_LEN ? wnet_long(napi, p, len) : NULL;
		if (!skb && (skb = napi_alloc_skb(napi, len)))
			skb_put_data(skb, p, len);
		WRITE_ONCE(ring->tail, ring->tail + 4 + round_up(len, 4));
		done++;
		if (!skb) {
			dev->stats.rx_dropped++;
			continue;
		}
		skb->protocol = eth_type_trans(skb, dev);
		if (!READ_ONCE(ring->raw))
			skb->ip_summed = CHECKSUM_UNNECESSARY;
		dev->stats.rx_packets++;
		dev->stats.rx_bytes += len;
		if (skb_is_gso(skb))
			netif_receive_skb(skb);
		else
			napi_gro_receive(napi, skb);
	}
	if (done < budget && napi_complete_done(napi, done) && ring->tail != READ_ONCE(ring->head))
		napi_schedule(napi);
	return done;
}

/* Real cards need checksums and short frames.  The stack does both when the card here says that it cannot. */
static netdev_features_t wnet_features(struct sk_buff *skb, struct net_device *dev, netdev_features_t f)
{
	return READ_ONCE(ring->raw) ? f & ~(NETIF_F_GSO_MASK | NETIF_F_CSUM_MASK) : f;
}

static netdev_tx_t wnet_xmit(struct sk_buff *skb, struct net_device *dev)
{
	const void *p = skb->data;

	if (skb_is_nonlinear(skb)) {
		p = ((struct wnet *)netdev_priv(dev))->bounce;
		if (skb->len > MOST || skb_copy_bits(skb, 0, (void *)p, skb->len)) {
			dev->stats.tx_dropped++;
			goto out;
		}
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
	.ndo_features_check = wnet_features, .ndo_validate_addr = eth_validate_addr, .ndo_set_mac_address = eth_mac_addr,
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
	w->bounce = alloc_pages_exact(MOST, GFP_KERNEL);
	if (!w->bounce)
		return -ENOMEM;
	dev->netdev_ops = &wnet_ops;
	dev->features |= NETIF_F_HW_CSUM | NETIF_F_SG | NETIF_F_HIGHDMA | NETIF_F_TSO | NETIF_F_TSO_ECN;
	dev->hw_features = dev->features;
	dev->priv_flags |= IFF_NO_QUEUE;	/* a frame is always taken at once */
	eth_hw_addr_set(dev, mac);
	netif_napi_add(dev, &w->napi, wnet_poll);
	strscpy(dev->name, "eth%d", IFNAMSIZ);
	err = register_netdev(dev);
	if (err)
		return err;
	return request_irq(WIRQ_NET, wnet_irq, 0, "eth0", dev);
}
device_initcall(wnet_init);
