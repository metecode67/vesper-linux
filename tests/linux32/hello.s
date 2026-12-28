# the smallest kind of 32-bit program: no library, only int $0x80
# as --32 hello.s -o hello.o; ld -m elf_i386 hello.o -o hello
	.globl _start
_start:	mov $4, %eax
	mov $1, %ebx
	mov $msg, %ecx
	mov $len, %edx
	int $0x80
	cmp $len, %eax
	jne 1f
	# what a new program finds: argc, no direction flag, its segments
	mov (%esp), %ebx
	mov %cs, %ax
	cmp $0x23, %ax
	jne 1f
	mov %ds, %ax
	mov %ss, %cx
	cmp %ax, %cx
	jne 1f
	# a handler without a way back: that is up to the kernel
	mov $48, %eax			# signal(SIGUSR1, handler)
	mov $10, %ebx
	mov $handler, %ecx
	int $0x80
	mov $20, %eax			# kill(getpid(), SIGUSR1)
	int $0x80
	mov %eax, %ebx
	mov $37, %eax
	mov $10, %ecx
	mov $0x1234, %edi
	int $0x80
	cmp $0x1234, %edi
	jne 1f
	cmpl $1, seen
	jne 1f
	mov $1, %eax
	mov $42, %ebx
	int $0x80
1:	mov $1, %eax
	mov $1, %ebx
	int $0x80
handler:
	cmpl $10, 4(%esp)
	jne 1b
	incl seen
	xor %edi, %edi
	ret
	.data
msg:	.ascii "Hello from 32 bits\n"
	len = . - msg
seen:	.long 0
