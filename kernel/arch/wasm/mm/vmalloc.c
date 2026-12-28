// SPDX-License-Identifier: GPL-2.0
/*
 * vmalloc for a machine whose kernel address space is linear memory itself:
 * there is no way to alias pages, so allocations are physically contiguous
 * and vmap() of scattered pages fails.  Users that merely want "big" memory
 * do not notice.
 */
#include <linux/mm.h>
#include <linux/export.h>
#include <linux/slab.h>
#include <linux/uio.h>
#include <linux/vmalloc.h>
#include <linux/hashtable.h>

struct vm_blk { struct hlist_node h; void *addr; unsigned long size; unsigned int order; };
static DEFINE_HASHTABLE(vm_blks, 8);
static atomic_long_t nr_vmalloc_pages;

static struct vm_blk *find_blk(const void *addr)
{
	struct vm_blk *b;

	hash_for_each_possible(vm_blks, b, h, (unsigned long)addr)
		if (b->addr == addr)
			return b;
	return NULL;
}

bool is_vmalloc_addr(const void *x)
{
	return !((unsigned long)x & ~PAGE_MASK) && find_blk(x);
}
EXPORT_SYMBOL(is_vmalloc_addr);

int is_vmalloc_or_module_addr(const void *x)
{
	return is_vmalloc_addr(x);
}

static void *vm_alloc(unsigned long size, gfp_t gfp)
{
	unsigned long pages = PAGE_ALIGN(size) >> PAGE_SHIFT;
	struct vm_blk *b;
	void *p;

	if (!size)
		return NULL;
	b = kmalloc(sizeof(*b), GFP_KERNEL);
	if (!b)
		return NULL;
	p = alloc_pages_exact(size, (gfp & ~(__GFP_COMP | __GFP_HIGHMEM)) | __GFP_NOWARN);
	if (!p) {
		pr_warn_ratelimited("vmalloc: no %lu contiguous pages\n", pages);
		kfree(b);
		return NULL;
	}
	b->addr = p;
	b->size = pages << PAGE_SHIFT;
	hash_add(vm_blks, &b->h, (unsigned long)p);
	atomic_long_add(pages, &nr_vmalloc_pages);
	return p;
}

void vfree(const void *addr)
{
	struct vm_blk *b;

	if (!addr)
		return;
	b = find_blk(addr);
	if (WARN(!b, "vfree of unknown %p\n", addr))
		return;
	hash_del(&b->h);
	atomic_long_sub(b->size >> PAGE_SHIFT, &nr_vmalloc_pages);
	free_pages_exact((void *)addr, b->size);
	kfree(b);
}
void vfree_atomic(const void *addr) { vfree(addr); }

void *__vmalloc_noprof(unsigned long size, gfp_t gfp) { return vm_alloc(size, gfp); }
void *vmalloc_noprof(unsigned long size) { return vm_alloc(size, GFP_KERNEL); }
void *vzalloc_noprof(unsigned long size) { return vm_alloc(size, GFP_KERNEL | __GFP_ZERO); }
void *vmalloc_user_noprof(unsigned long size) { return vm_alloc(size, GFP_KERNEL | __GFP_ZERO); }
void *vmalloc_node_noprof(unsigned long size, int node) { return vm_alloc(size, GFP_KERNEL); }
void *vzalloc_node_noprof(unsigned long size, int node) { return vm_alloc(size, GFP_KERNEL | __GFP_ZERO); }
void *vmalloc_32_noprof(unsigned long size) { return vm_alloc(size, GFP_KERNEL); }
void *vmalloc_32_user_noprof(unsigned long size) { return vm_alloc(size, GFP_KERNEL | __GFP_ZERO); }
void *vmalloc_huge_node_noprof(unsigned long size, gfp_t gfp, int node) { return vm_alloc(size, gfp); }
void *__vmalloc_node_noprof(unsigned long size, unsigned long align, gfp_t gfp, int node, const void *caller)
{ return vm_alloc(size, gfp); }
void *__vmalloc_node_range_noprof(unsigned long size, unsigned long align, unsigned long start,
		unsigned long end, gfp_t gfp, pgprot_t prot, unsigned long vm_flags, int node, const void *caller)
{ return vm_alloc(size, gfp); }
EXPORT_SYMBOL(vfree);

void *vrealloc_node_align_noprof(const void *p, size_t size, unsigned long align, gfp_t flags, int node)
{
	struct vm_blk *b;
	void *n;

	if (!size) {
		vfree(p);
		return NULL;
	}
	if (!p)
		return vm_alloc(size, flags);
	b = find_blk(p);
	if (WARN_ON(!b))
		return NULL;
	if (size <= b->size)
		return (void *)p;
	n = vm_alloc(size, flags);
	if (n) {
		memcpy(n, p, b->size);
		vfree(p);
	}
	return n;
}

struct page *vmalloc_to_page(const void *addr) { return virt_to_page(addr); }
unsigned long vmalloc_to_pfn(const void *addr) { return virt_to_pfn(addr); }
unsigned long vmalloc_nr_pages(void) { return atomic_long_read(&nr_vmalloc_pages); }
long vread_iter(struct iov_iter *iter, const char *addr, size_t count) { return copy_to_iter(addr, count, iter); }

void *vmap(struct page **pages, unsigned int count, unsigned long flags, pgprot_t prot)
{
	unsigned int i;

	/* possible only if the pages happen to be adjacent */
	for (i = 1; i < count; i++)
		if (page_to_pfn(pages[i]) != page_to_pfn(pages[0]) + i)
			return NULL;
	return count ? page_address(pages[0]) : NULL;
}
void vunmap(const void *addr) { }
/*
 * This one is only for moments, to look at what is in the pages (FUSE does so with directories).  So when they are
 * not adjacent, a copy will do.
 */
struct ram_copy {
	struct ram_copy *next;
	void *at;
};
static struct ram_copy *ram_copies;
void *vm_map_ram(struct page **pages, unsigned int count, int node)
{
	void *p = vmap(pages, count, 0, PAGE_KERNEL);
	struct ram_copy *c;
	unsigned int i;

	if (p || !count)
		return p;
	c = kmalloc(sizeof(*c), GFP_KERNEL);
	p = c ? vm_alloc((unsigned long)count << PAGE_SHIFT, GFP_KERNEL) : NULL;
	if (!p) {
		kfree(c);
		return NULL;
	}
	for (i = 0; i < count; i++)
		memcpy(p + i * PAGE_SIZE, page_address(pages[i]), PAGE_SIZE);
	c->at = p;
	c->next = ram_copies;
	ram_copies = c;
	return p;
}
void vm_unmap_ram(const void *mem, unsigned int count)
{
	struct ram_copy **q, *c;

	for (q = &ram_copies; (c = *q); q = &c->next)
		if (c->at == mem) {
			*q = c->next;
			vfree(mem);
			kfree(c);
			return;
		}
}
void vm_unmap_aliases(void) { }
void *vmap_pfn(unsigned long *pfns, unsigned int count, pgprot_t prot) { return NULL; }
struct vm_struct *find_vm_area(const void *addr) { return NULL; }
struct vm_struct *remove_vm_area(const void *addr) { return NULL; }
void free_vm_area(struct vm_struct *area) { }
struct vm_struct *get_vm_area(unsigned long size, unsigned long flags) { return NULL; }
struct vm_struct *get_vm_area_caller(unsigned long size, unsigned long flags, const void *caller) { return NULL; }
void __init vmalloc_init(void);
void __init vmalloc_init(void) { }
void __init vm_area_add_early(struct vm_struct *vm) { }
void __init vm_area_register_early(struct vm_struct *vm, size_t align) { }
int register_vmap_purge_notifier(struct notifier_block *nb) { return 0; }
int unregister_vmap_purge_notifier(struct notifier_block *nb) { return 0; }
bool vmalloc_dump_obj(void *object) { return false; }

int remap_vmalloc_range_partial(struct vm_area_struct *vma, unsigned long uaddr, void *kaddr,
				unsigned long pgoff, unsigned long size)
{
	struct vm_blk *b = find_blk(kaddr);
	unsigned long off = pgoff << PAGE_SHIFT;

	size = PAGE_ALIGN(size);
	if (!PAGE_ALIGNED(uaddr) || !PAGE_ALIGNED(kaddr) || !b || off + size > b->size)
		return -EINVAL;
	for (kaddr += off; size; size -= PAGE_SIZE, uaddr += PAGE_SIZE, kaddr += PAGE_SIZE) {
		int ret = vm_insert_page(vma, uaddr, virt_to_page(kaddr));

		if (ret)
			return ret;
	}
	vm_flags_set(vma, VM_DONTEXPAND | VM_DONTDUMP);
	return 0;
}
int remap_vmalloc_range(struct vm_area_struct *vma, void *addr, unsigned long pgoff)
{
	return remap_vmalloc_range_partial(vma, vma->vm_start, addr, pgoff, vma->vm_end - vma->vm_start);
}
