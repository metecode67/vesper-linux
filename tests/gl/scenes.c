/*
 * scenes: pictures made of hundreds of small batches, the way some kinds of games draw them, to measure what a batch costs.
 * scenes [-n PICTURES] [NAME...]: time per picture in the machine; with TRACE= in local.js, a recording for bench.js.
 *   chunks   Minecraft 1.8: display lists with a matrix each, entities, text letter by letter, OpenGL 2
 *   d3d9     Direct3D 9 in Wine: constants, textures and state change before every batch, one buffer with offsets
 *   blocks   a newer engine: uniform blocks, instances, several targets, passes over the whole picture
 *   stream   vertices written for every batch into a large buffer
 *   upload   parts of textures and of buffers that change in every picture
 *   queries  whether something was seen, asked in one picture and answered in the next, as for lens flares
 */
#define GL_GLEXT_PROTOTYPES
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GL/gl.h>
#include <GL/glext.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define W 854
#define H 480
static GLuint fbo, color, depth, tex[16], cur;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static unsigned rnd(void) { static unsigned r = 7; return (r = r * 1103515245 + 12345) >> 16 & 32767; }
static GLuint program(const char *v, const char *f)
{
	GLuint p = glCreateProgram(); const char *s[] = { v, f }; char log[1000]; GLint ok;

	for (int i = 0; i < 2; i++) { GLuint x = glCreateShader(i ? GL_FRAGMENT_SHADER : GL_VERTEX_SHADER); glShaderSource(x, 1, &s[i], NULL); glCompileShader(x); glGetShaderiv(x, GL_COMPILE_STATUS, &ok); if (!ok) { glGetShaderInfoLog(x, 1000, NULL, log); printf("%s\n", log); } glAttachShader(p, x); }
	glLinkProgram(p); glGetProgramiv(p, GL_LINK_STATUS, &ok); if (!ok) { glGetProgramInfoLog(p, 1000, NULL, log); printf("%s\n", log); } glUseProgram(p); return cur = p;
}
#define U(n) glGetUniformLocation(cur, n)
static void screen(void) { glBindFramebuffer(GL_FRAMEBUFFER, fbo); glViewport(0, 0, W, H); glClearColor(.5, .7, 1, 1); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT); }
static void pixels(unsigned char *p, int n) { for (int i = 0; i < n; i++) p[i] = rnd(); }

struct vert { float x, y, z; unsigned char c[4]; float u, v; short l[2]; };
static void cube(struct vert *v, float x, float y, float z, float s)
{
	static const unsigned char f[6][4] = { { 0, 1, 3, 2 }, { 4, 6, 7, 5 }, { 0, 4, 5, 1 }, { 2, 3, 7, 6 }, { 0, 2, 6, 4 }, { 1, 5, 7, 3 } };
	for (int i = 0; i < 24; i++) { int k = f[i / 4][i % 4]; v[i] = (struct vert){ x + (k & 1) * s, y + (k >> 1 & 1) * s, z + (k >> 2) * s, { 180 + i, 200, 220 - i, 255 }, (i & 1) * .06f, (i >> 1 & 1) * .06f, { 240, 240 } }; }
}
static void chunks(int n)
{
	static GLuint l; static struct vert v[24 * 40];
	if (!l) {
		l = glGenLists(300);
		for (int k = 0; k < 300; k++) {
			for (int i = 0; i < 40; i++) cube(v + i * 24, rnd() % 16, rnd() % 16, rnd() % 16, 1);
			glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY); glEnableClientState(GL_TEXTURE_COORD_ARRAY); glVertexPointer(3, GL_FLOAT, sizeof(*v), &v->x); glColorPointer(4, GL_UNSIGNED_BYTE, sizeof(*v), v->c); glTexCoordPointer(2, GL_FLOAT, sizeof(*v), &v->u);
			glClientActiveTexture(GL_TEXTURE1); glTexCoordPointer(2, GL_SHORT, sizeof(*v), v->l); glEnableClientState(GL_TEXTURE_COORD_ARRAY); glClientActiveTexture(GL_TEXTURE0);
			glNewList(l + k, GL_COMPILE); glDrawArrays(GL_QUADS, 0, k < 200 ? 24 * 40 : 24); glEndList();
			glClientActiveTexture(GL_TEXTURE1); glDisableClientState(GL_TEXTURE_COORD_ARRAY); glClientActiveTexture(GL_TEXTURE0); glDisableClientState(GL_COLOR_ARRAY); glDisableClientState(GL_TEXTURE_COORD_ARRAY);
		}
	}
	screen(); glUseProgram(0); glEnable(GL_DEPTH_TEST); glDepthFunc(GL_LEQUAL); glEnable(GL_CULL_FACE); glEnable(GL_ALPHA_TEST); glAlphaFunc(GL_GREATER, .1f); glEnable(GL_FOG); glFogi(GL_FOG_MODE, GL_LINEAR); glFogf(GL_FOG_START, 30); glFogf(GL_FOG_END, 120); glEnable(GL_TEXTURE_2D);
	glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, tex[1]); glEnable(GL_TEXTURE_2D); glMatrixMode(GL_TEXTURE); glLoadIdentity(); glScalef(1 / 256.f, 1 / 256.f, 1); glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, tex[0]);
	glMatrixMode(GL_PROJECTION); glLoadIdentity(); glFrustum(-.09, .09, -.05, .05, .05, 200); glMatrixMode(GL_MODELVIEW); glLoadIdentity(); glRotatef(20, 1, 0, 0); glRotatef(n * 3, 0, 1, 0); glTranslatef(-80, -30, -80);
	for (int k = 0; k < 200; k++) { glPushMatrix(); glTranslatef(k % 10 * 16, k / 100 * 16, k / 10 % 10 * 16); glCallList(l + k); glPopMatrix(); }
	/* animals: six boxes each */
	for (int k = 0; k < 40; k++) { glBindTexture(GL_TEXTURE_2D, tex[2 + k % 4]); glPushMatrix(); glTranslatef(60 + k % 8 * 5, 20, 60 + k / 8 * 5); glRotatef(k * 20 + n, 0, 1, 0); for (int j = 0; j < 6; j++) { glPushMatrix(); glTranslatef(j * .4, 0, 0); glRotatef(n * 7 + j * 30, 1, 0, 0); glColor4f(1, 1 - j * .1, 1, 1); glCallList(l + 200 + j); glPopMatrix(); } glPopMatrix(); }
	/* what is written on the screen */
	glDisable(GL_DEPTH_TEST); glDisable(GL_FOG); glDisable(GL_CULL_FACE); glActiveTexture(GL_TEXTURE1); glDisable(GL_TEXTURE_2D); glActiveTexture(GL_TEXTURE0); glMatrixMode(GL_PROJECTION); glLoadIdentity(); glOrtho(0, W, H, 0, -10, 10); glMatrixMode(GL_MODELVIEW); glLoadIdentity(); glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
	for (int k = 0; k < 12; k++) { glBindTexture(GL_TEXTURE_2D, tex[6]); glColor4f(1, 1, k & 1, 1); for (int j = 0; j < 25; j++) { float x = 5 + j * 8, y = 5 + k * 10, u = (k * 7 + j) % 16 / 16.f; glBegin(GL_TRIANGLE_STRIP); glTexCoord2f(u, 0); glVertex3f(x, y, 0); glTexCoord2f(u, .06); glVertex3f(x, y + 8, 0); glTexCoord2f(u + .06, 0); glVertex3f(x + 8, y, 0); glTexCoord2f(u + .06, .06); glVertex3f(x + 8, y + 8, 0); glEnd(); } glBindTexture(GL_TEXTURE_2D, tex[7]); glBegin(GL_QUADS); glVertex2f(300, k * 20); glVertex2f(300, k * 20 + 16); glVertex2f(316, k * 20 + 16); glVertex2f(316, k * 20); glEnd(); }
	glDisable(GL_BLEND); glDisable(GL_ALPHA_TEST); glDisable(GL_TEXTURE_2D);
}

static void d3d9(int n)
{
	static GLuint p[4], vb, ib, vao; static float c[256][4];
	if (!vb) {
		for (int k = 0; k < 4; k++) { char f[900]; p[k] = program("#version 330\nuniform vec4 vs_c[256]; uniform vec4 pos_fixup; layout(location=0) in vec4 a; layout(location=1) in vec4 b; layout(location=2) in vec2 t; out vec4 c; out vec2 u; void main() { vec4 p; p.x = dot(a, vs_c[0]); p.y = dot(a, vs_c[1]); p.z = dot(a, vs_c[2]); p.w = dot(a, vs_c[3]); int i = int(b.w * 3.); c = max(dot(b.xyz, vs_c[4].xyz), .1) * vs_c[5] + vs_c[6 + i]; u = t * vs_c[10].xy; gl_Position = p * vec4(pos_fixup.xy, 1., 1.); }",
			(sprintf(f, "#version 330\nuniform vec4 ps_c[32]; uniform sampler2D s0, s1; in vec4 c; in vec2 u; out vec4 o; uniform vec4 fog; uniform float ref; void main() { vec4 t = texture(s0, u); %s o = t * c * ps_c[0] + ps_c[1]; if (o.a < ref) discard; o.rgb = mix(fog.rgb, o.rgb, clamp(gl_FragCoord.z * fog.w, 0., 1.)); }", k & 1 ? "t *= texture(s1, u * 2.);" : k & 2 ? "t.rgb = t.bgr * ps_c[3].xyz;" : ""), f)); glUniform1i(U("s0"), 0); glUniform1i(U("s1"), 1); }
		glGenVertexArrays(1, &vao); glGenBuffers(1, &vb); glGenBuffers(1, &ib); glBindVertexArray(vao); glBindBuffer(GL_ARRAY_BUFFER, vb); struct vert *v = malloc(24 * 1000 * sizeof(*v)); for (int i = 0; i < 1000; i++) cube(v + i * 24, -.5, -.5, -.5, 1); glBufferData(GL_ARRAY_BUFFER, 24 * 1000 * sizeof(*v), v, GL_STATIC_DRAW); free(v);
		unsigned short *x = malloc(72000); for (int i = 0; i < 36000; i++) { static const char q[] = { 0, 1, 2, 0, 2, 3 }; x[i] = i / 6 % 6 * 4 + q[i % 6]; } glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ib); glBufferData(GL_ELEMENT_ARRAY_BUFFER, 72000, x, GL_STATIC_DRAW); free(x);
	}
	screen(); glBindVertexArray(vao); glEnable(GL_DEPTH_TEST); glDepthFunc(GL_LEQUAL);
	glBindBuffer(GL_ARRAY_BUFFER, vb); glEnableVertexAttribArray(0); glVertexAttribPointer(0, 3, GL_FLOAT, 0, 28, 0); glEnableVertexAttribArray(1); glVertexAttribPointer(1, 4, GL_UNSIGNED_BYTE, 1, 28, (void *)12); glEnableVertexAttribArray(2); glVertexAttribPointer(2, 2, GL_FLOAT, 0, 28, (void *)16);
	for (int k = 0; k < 800; k++) {
		float a = n * .05f + k, s = sinf(a) * .05f, o = cosf(a) * .05f; int q = k / 10 % 4; glUseProgram(cur = p[q]);
		memcpy(c, (float[4][4]){ { o, 0, s, (k % 40 - 20) * .05f }, { 0, .08, 0, (k / 40 - 10) * .1f }, { -s, 0, o, .5 }, { 0, 0, 0, 1 } }, 64); c[4][0] = .5; c[5][k & 3] = .8; c[6][0] = k * .001f; c[10][0] = c[10][1] = 1;
		static GLint lv[4], lp[4], lf[4], lr[4], lx[4]; if (!lx[q]) { lv[q] = U("vs_c"); lp[q] = U("ps_c"); lf[q] = U("fog"); lr[q] = U("ref"); lx[q] = U("pos_fixup"); }
		glUniform4fv(lv[q], 12, c[0]); glUniform4fv(lp[q], 4, (float[]){ 1, 1, k % 7 * .1f, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, .5, 1 }); if (k % 10 == 0) { glUniform4f(lx[q], 1, 1, 0, 0); glUniform4f(lf[q], .5, .6, .7, 4); glUniform1f(lr[q], .1); }
		glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, tex[k / 3 % 8]); if (q & 1) { glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, tex[8 + k % 5]); }
		if (k % 16 == 0) { glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA); glDepthMask(0); } else if (k % 16 == 4) { glDisable(GL_BLEND); glDepthMask(1); } if (k % 8 == 0) { glEnable(GL_CULL_FACE); glCullFace(GL_FRONT); } else if (k % 8 == 5) glDisable(GL_CULL_FACE);
		glDrawElementsBaseVertex(GL_TRIANGLES, 36, GL_UNSIGNED_SHORT, (void *)(k % 100 * 72l), k * 24);
	}
	glDisable(GL_CULL_FACE); glDisable(GL_BLEND); glDepthMask(1); glActiveTexture(GL_TEXTURE0);
}

static void blocks(int n)
{
	static GLuint p, q, vb, ib, vao, u, g, t[3], in; static unsigned char ub[256 * 400];
	if (!p) {
		p = program("#version 330\nlayout(location=0) in vec3 a; layout(location=1) in vec4 b; layout(location=2) in vec2 t; layout(location=3) in vec4 i; layout(std140) uniform Frame { mat4 vp; vec4 sun; }; layout(std140) uniform Object { mat4 m; vec4 tint; }; out vec3 c; out vec2 v; void main() { vec4 p = m * vec4(a * i.w + i.xyz, 1.); gl_Position = vp * p; c = b.rgb * tint.rgb * sun.xyz; v = t; }", "#version 330\nin vec3 c; in vec2 v; uniform sampler2D s; layout(location=0) out vec4 o; layout(location=1) out vec4 k; void main() { o = vec4(c, 1.) * texture(s, v); k = vec4(gl_FragCoord.zzz, 1.); }");
		glUniformBlockBinding(p, glGetUniformBlockIndex(p, "Frame"), 0); glUniformBlockBinding(p, glGetUniformBlockIndex(p, "Object"), 1); q = program("#version 330\nout vec2 v; void main() { v = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.; gl_Position = vec4(v * 2. - 1., 0., 1.); }", "#version 330\nin vec2 v; uniform sampler2D a, b; uniform vec2 d; out vec4 o; void main() { o = vec4(0.); for (int i = -2; i < 3; i++) o += texture(a, v + d * float(i)) * .2; o.r += texture(b, v).x * .1; }"); glUniform1i(U("a"), 0); glUniform1i(U("b"), 1);
		glGenVertexArrays(1, &vao); glBindVertexArray(vao); glGenBuffers(1, &vb); glGenBuffers(1, &ib); glGenBuffers(1, &u); glGenBuffers(1, &in); struct vert v[24]; cube(v, -.5, -.5, -.5, 1); glBindBuffer(GL_ARRAY_BUFFER, vb); glBufferData(GL_ARRAY_BUFFER, sizeof(v), v, GL_STATIC_DRAW); unsigned short x[36]; for (int i = 0; i < 36; i++) { static const char f[] = { 0, 1, 2, 0, 2, 3 }; x[i] = i / 6 * 4 + f[i % 6]; } glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ib); glBufferData(GL_ELEMENT_ARRAY_BUFFER, 72, x, GL_STATIC_DRAW);
		glEnableVertexAttribArray(0); glVertexAttribPointer(0, 3, GL_FLOAT, 0, 28, 0); glEnableVertexAttribArray(1); glVertexAttribPointer(1, 4, GL_UNSIGNED_BYTE, 1, 28, (void *)12); glEnableVertexAttribArray(2); glVertexAttribPointer(2, 2, GL_FLOAT, 0, 28, (void *)16);
		float i4[64][4]; for (int i = 0; i < 64; i++) for (int j = 0; j < 4; j++) i4[i][j] = j == 3 ? .3 : rnd() % 100 * .05 - 2.5; glBindBuffer(GL_ARRAY_BUFFER, in); glBufferData(GL_ARRAY_BUFFER, sizeof(i4), i4, GL_STATIC_DRAW); glEnableVertexAttribArray(3); glVertexAttribPointer(3, 4, GL_FLOAT, 0, 0, 0); glVertexAttribDivisor(3, 1);
		glGenFramebuffers(1, &g); glBindFramebuffer(GL_FRAMEBUFFER, g); glGenTextures(3, t); for (int i = 0; i < 3; i++) { glBindTexture(GL_TEXTURE_2D, t[i]); glTexStorage2D(GL_TEXTURE_2D, 1, i ? GL_RGBA8 : GL_RGBA16F, W, H); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); }
	}
	glBindBuffer(GL_UNIFORM_BUFFER, u); for (int k = 0; k < 300; k++) { float *m = (float *)(ub + 256 * k), a = n * .04f + k; memset(m, 0, 80); if (k) { m[0] = cosf(a); m[2] = sinf(a); m[5] = 1; m[8] = -m[2]; m[10] = m[0]; m[12] = k % 20 - 10; m[13] = k / 20 - 7; m[14] = -9; m[15] = 1; m[16] = .7; m[17] = 1; m[18] = k * .003f; } else { m[0] = .6; m[5] = 1; m[10] = -1; m[11] = -1; m[14] = -.2; m[16] = m[17] = m[18] = 1; } }
	glBufferData(GL_UNIFORM_BUFFER, 256 * 300, ub, GL_STREAM_DRAW); glBindVertexArray(vao); glUseProgram(p); glEnable(GL_DEPTH_TEST);
	glBindFramebuffer(GL_FRAMEBUFFER, g); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, t[0], 0); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT1, GL_TEXTURE_2D, t[1], 0); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, depth, 0); glDrawBuffers(2, (GLenum[]){ GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1 }); glViewport(0, 0, W, H); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
	glBindBufferRange(GL_UNIFORM_BUFFER, 0, u, 0, 80); for (int k = 1; k < 300; k++) { glBindBufferRange(GL_UNIFORM_BUFFER, 1, u, 256 * k, 80); glBindTexture(GL_TEXTURE_2D, tex[k / 5 % 8]); glDrawElementsInstanced(GL_TRIANGLES, 36, GL_UNSIGNED_SHORT, 0, 1 + k % 5); }
	glDisable(GL_DEPTH_TEST); glUseProgram(cur = q); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT1, GL_TEXTURE_2D, 0, 0); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, 0, 0); glDrawBuffer(GL_COLOR_ATTACHMENT0); glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, t[1]); glActiveTexture(GL_TEXTURE0);
	for (int i = 0; i < 4; i++) { if (i == 3) glBindFramebuffer(GL_FRAMEBUFFER, fbo); else glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, t[i & 1 ? 0 : 2], 0); glBindTexture(GL_TEXTURE_2D, t[i & 1 ? 2 : 0]); glUniform2f(U("d"), i & 1 ? 0 : 1. / W, i & 1 ? 1. / H : 0); glDrawArrays(GL_TRIANGLES, 0, 3); }
}

static void stream(int n)
{
	static GLuint p, vb, vao; static int at; const int size = 1 << 20;
	if (!p) { p = program("#version 330\nlayout(location=0) in vec2 a; layout(location=1) in vec4 c; uniform vec4 k; out vec4 v; void main() { v = c; gl_Position = vec4(a * k.xy + k.zw, 0., 1.); }", "#version 330\nin vec4 v; out vec4 o; void main() { o = v; }"); glGenVertexArrays(1, &vao); glGenBuffers(1, &vb); glBindBuffer(GL_ARRAY_BUFFER, vb); glBufferData(GL_ARRAY_BUFFER, size, NULL, GL_STREAM_DRAW); }
	screen(); glUseProgram(cur = p); glUniform4f(U("k"), 1, 1, 0, 0); glBindVertexArray(vao); glBindBuffer(GL_ARRAY_BUFFER, vb);
	for (int k = 0; k < 400; k++) {
		struct { float x, y; unsigned char c[4]; } *v; int m = 12 + k % 5 * 6, len = m * 12; if (at + len > size) { at = 0; glBufferData(GL_ARRAY_BUFFER, size, NULL, GL_STREAM_DRAW); }
		v = glMapBufferRange(GL_ARRAY_BUFFER, at, len, GL_MAP_WRITE_BIT | GL_MAP_UNSYNCHRONIZED_BIT | GL_MAP_INVALIDATE_RANGE_BIT); for (int i = 0; i < m; i++) { v[i].x = (k % 20 - 10) * .1 + (i % 3 == 1) * .08 + (i / 6) * .005; v[i].y = (k / 20 - 10) * .1 + (i % 3 == 2) * .08 + sinf(n * .1 + k) * .02; v[i].c[0] = k; v[i].c[1] = i * 9; v[i].c[2] = n; v[i].c[3] = 255; } glUnmapBuffer(GL_ARRAY_BUFFER);
		glEnableVertexAttribArray(0); glVertexAttribPointer(0, 2, GL_FLOAT, 0, 12, (void *)(long)at); glEnableVertexAttribArray(1); glVertexAttribPointer(1, 4, GL_UNSIGNED_BYTE, 1, 12, (void *)(long)(at + 8)); glDrawArrays(GL_TRIANGLES, 0, m); at += len;
	}
}

static void upload(int n)
{
	static GLuint p, vb, vao; static unsigned char b[16 * 16 * 4 * 64]; static float a[1 << 18];
	if (!p) { p = program("#version 330\nlayout(location=0) in vec4 a; uniform vec2 k; out vec2 v; void main() { v = a.zw; gl_Position = vec4(a.xy * .1 + k, 0., 1.); }", "#version 330\nin vec2 v; uniform sampler2D s; out vec4 o; void main() { o = texture(s, v); }"); glGenVertexArrays(1, &vao); glGenBuffers(1, &vb); glBindBuffer(GL_ARRAY_BUFFER, vb); for (int i = 0; i < 1 << 18; i++) a[i] = (i & 15) == 0 || (i & 15) == 5 ? .5 : i & 1; glBufferData(GL_ARRAY_BUFFER, sizeof(a), a, GL_DYNAMIC_DRAW); }
	screen(); glUseProgram(cur = p); glBindVertexArray(vao); glBindBuffer(GL_ARRAY_BUFFER, vb); glEnableVertexAttribArray(0); glVertexAttribPointer(0, 4, GL_FLOAT, 0, 0, 0); glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
	for (int k = 0; k < 30; k++) { pixels(b, 1024); glBindTexture(GL_TEXTURE_2D, tex[0]); glTexSubImage2D(GL_TEXTURE_2D, 0, k % 16 * 16, k / 16 * 16, 16, 16, GL_BGRA, GL_UNSIGNED_INT_8_8_8_8_REV, b); }
	for (int k = 0; k < 60; k++) { a[0] = sinf(k + n); glBufferSubData(GL_ARRAY_BUFFER, 0, 64, a); glBufferSubData(GL_ARRAY_BUFFER, sizeof(a) - 4096 + k * 64, 64, a + 32); glUniform2f(U("k"), k % 10 * .2 - .9, k / 10 * .3 - .8); glBindTexture(GL_TEXTURE_2D, tex[k % 8]); glDrawArrays(GL_TRIANGLES, k * 3, 3); }
}

static void queries(int n)
{
	static GLuint q[10], p, vb, vao; static int asked; static float a[8] = { -1, -1, 1, -1, -1, 1, 1, 1 }; GLuint r;
	if (!p) { p = program("#version 330\nlayout(location=0) in vec2 a; uniform vec2 k; void main() { gl_Position = vec4(a * .1 + k, 0., 1.); }", "#version 330\nout vec4 o; void main() { o = vec4(1.); }"); glGenVertexArrays(1, &vao); glBindVertexArray(vao); glGenBuffers(1, &vb); glBindBuffer(GL_ARRAY_BUFFER, vb); glBufferData(GL_ARRAY_BUFFER, sizeof(a), a, GL_STATIC_DRAW); glGenQueries(10, q); }
	screen(); glUseProgram(cur = p); glBindVertexArray(vao); glBindBuffer(GL_ARRAY_BUFFER, vb); glEnableVertexAttribArray(0); glVertexAttribPointer(0, 2, GL_FLOAT, 0, 0, 0);
	for (int k = 0; k < 10; k++) { if (asked) { glGetQueryObjectuiv(q[k], GL_QUERY_RESULT, &r); if (!r != (k == 9)) printf("query %d: %u\n", k, r); } glUniform2f(U("k"), k == 9 ? 4 : k * .2 - .9, sinf(n + k) * .8); glBeginQuery(GL_SAMPLES_PASSED, q[k]); glDrawArrays(GL_TRIANGLE_STRIP, 0, 4); glEndQuery(GL_SAMPLES_PASSED); } asked = 1;
}

int main(int c, char **v)
{
	static const struct { const char *n; void (*f)(int); } S[] = { { "chunks", chunks }, { "d3d9", d3d9 }, { "blocks", blocks }, { "stream", stream }, { "upload", upload }, { "queries", queries } }; int pictures = 30, first = 1; EGLConfig cfg; EGLint n;
	if (c > 2 && !strcmp(v[1], "-n")) { pictures = atoi(v[2]); first = 3; } EGLDisplay d = eglGetPlatformDisplay(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL); eglInitialize(d, NULL, NULL); eglBindAPI(EGL_OPENGL_API); eglChooseConfig(d, (EGLint[]){ EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT, EGL_SURFACE_TYPE, 0, EGL_NONE }, &cfg, 1, &n);
	EGLContext k = eglCreateContext(d, cfg, EGL_NO_CONTEXT, (EGLint[]){ EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 3, EGL_CONTEXT_OPENGL_PROFILE_MASK, EGL_CONTEXT_OPENGL_COMPATIBILITY_PROFILE_BIT, EGL_NONE }); if (!k) k = eglCreateContext(d, cfg, EGL_NO_CONTEXT, NULL); eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, k);
	printf("%s, %s\n", glGetString(GL_RENDERER), glGetString(GL_VERSION)); unsigned char *b = malloc(256 * 256 * 4); glGenTextures(16, tex); for (int i = 0; i < 16; i++) { glBindTexture(GL_TEXTURE_2D, tex[i]); pixels(b, 256 * 256 * 4); for (int j = 3; j < 256 * 256 * 4; j += 4) b[j] |= 128; glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, i & 1 ? GL_LINEAR_MIPMAP_LINEAR : GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, i & 2 ? GL_LINEAR : GL_NEAREST); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, i < 8 ? 256 : 16, i < 8 ? 256 : 16, 0, GL_BGRA, GL_UNSIGNED_BYTE, b); glGenerateMipmap(GL_TEXTURE_2D); }
	glGenFramebuffers(1, &fbo); glGenTextures(1, &color); glGenTextures(1, &depth); glBindTexture(GL_TEXTURE_2D, color); glTexStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, W, H); glBindTexture(GL_TEXTURE_2D, depth); glTexStorage2D(GL_TEXTURE_2D, 1, GL_DEPTH_COMPONENT24, W, H); glBindFramebuffer(GL_FRAMEBUFFER, fbo); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, color, 0); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, depth, 0);
	for (unsigned i = 0; i < sizeof(S) / sizeof(*S); i++) {
		int on = first >= c; for (int j = first; j < c; j++) on |= !strcmp(v[j], S[i].n); if (!on) continue;
		S[i].f(0); S[i].f(1); glFinish(); double t = now(), sent = 0; for (int j = 0; j < pictures; j++) { double a = now(); S[i].f(j + 2); glFlush(); sent += now() - a; glFinish(); } t = now() - t; unsigned h = 5381; glBindFramebuffer(GL_FRAMEBUFFER, fbo); unsigned char *q = malloc(W * H * 4); glReadPixels(0, 0, W, H, GL_RGBA, GL_UNSIGNED_BYTE, q); for (int j = 0; j < W * H * 4; j++) h = h * 33 + q[j]; free(q);
		printf("%s: %.2f ms per picture, %.2f until it is sent, sum %08x%s\n", S[i].n, t / pictures, sent / pictures, h, glGetError() ? " GL ERROR" : ""); fflush(stdout);
	}
	return 0;
}
