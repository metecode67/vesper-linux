; nasm -felf64 hello.asm && ld hello.o -o hello && ./hello
global _start
section .data
msg:	db "Hello from x86_64 machine code", 10
len	equ $ - msg
section .text
_start:	mov eax, 1		; write(1, msg, len)
	mov edi, 1
	lea rsi, [rel msg]
	mov edx, len
	syscall
	mov eax, 60		; exit(0)
	xor edi, edi
	syscall
