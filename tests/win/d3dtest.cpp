// Direct3D 9, Direct3D 11 and OpenGL in a small window: draws, reads back what was drawn, and counts pictures.
// d3dtest.exe [9|11|gl]... [-n FRAMES] [-s SIZE]
#include <windows.h>
#include <d3d9.h>
#include <d3d11.h>
#include <d3dcompiler.h>
#include <GL/gl.h>
#include <stdio.h>
#include <math.h>
static int frames = 30, size = 256; static HWND wnd;
static double now() { LARGE_INTEGER f, c; QueryPerformanceFrequency(&f); QueryPerformanceCounter(&c); return (double)c.QuadPart / f.QuadPart; }
static void pump() { MSG m; while (PeekMessageA(&m, 0, 0, 0, PM_REMOVE)) DispatchMessageA(&m); }
#define T(x) do { HRESULT h_ = (x); if (FAILED(h_)) { printf("%s failed: %08lx\n", #x, (unsigned long)h_); fflush(stdout); return 1; } } while (0)
static void result(const char *what, const char *on, unsigned mid, unsigned corner, double first, double per) {
  printf("%s: middle %06x, corner %06x\n", what, mid & 0xffffff, corner & 0xffffff); fprintf(stderr, "%s on %s: first picture after %.2f s, then %.1f per second\n", what, on, first, 1 / per); fflush(stdout);
}
static HWND make(const char *t) { RECT r = {0, 0, size, size}; AdjustWindowRect(&r, WS_OVERLAPPEDWINDOW, 0); wnd = CreateWindowA("t", t, WS_OVERLAPPEDWINDOW | WS_VISIBLE, 40, 40, r.right - r.left, r.bottom - r.top, 0, 0, GetModuleHandle(0), 0); pump(); return wnd; }

static int d9() {
  double t0 = now(); HMODULE dll = LoadLibraryA("d3d9.dll"); if (!dll) { printf("no d3d9.dll\n"); return 1; }
  IDirect3D9 *d = ((IDirect3D9 *(WINAPI *)(UINT))GetProcAddress(dll, "Direct3DCreate9"))(D3D_SDK_VERSION); if (!d) { printf("no Direct3D 9\n"); return 1; }
  D3DPRESENT_PARAMETERS p = {}; p.Windowed = 1; p.SwapEffect = D3DSWAPEFFECT_COPY; p.BackBufferFormat = D3DFMT_X8R8G8B8; p.BackBufferWidth = p.BackBufferHeight = size; p.EnableAutoDepthStencil = 1; p.AutoDepthStencilFormat = D3DFMT_D24S8; p.PresentationInterval = D3DPRESENT_INTERVAL_IMMEDIATE; p.hDeviceWindow = make("Direct3D 9");
  D3DADAPTER_IDENTIFIER9 id = {}; d->GetAdapterIdentifier(0, 0, &id); IDirect3DDevice9 *v; T(d->CreateDevice(0, D3DDEVTYPE_HAL, wnd, D3DCREATE_HARDWARE_VERTEXPROCESSING, &p, &v));
  struct V { float x, y, z; DWORD c; }; double first = 0, t1 = 0; unsigned mid = 0, corner = 0;
  IDirect3DTexture9 *tex; T(v->CreateTexture(64, 64, 1, 0, D3DFMT_X8R8G8B8, D3DPOOL_MANAGED, &tex, 0)); D3DLOCKED_RECT l; T(tex->LockRect(0, &l, 0, 0)); for (int y = 0; y < 64; y++) for (int x = 0; x < 64; x++) ((DWORD *)((char *)l.pBits + y * l.Pitch))[x] = (x ^ y) & 8 ? 0xffffff : 0x808080; tex->UnlockRect(0);
  v->SetRenderState(D3DRS_LIGHTING, 0); v->SetRenderState(D3DRS_CULLMODE, D3DCULL_NONE);
  for (int i = 0; i < frames; i++) {
    float a = i * 0.1f; D3DMATRIX w = {}; w._11 = w._22 = cosf(a); w._12 = sinf(a); w._21 = -w._12; w._33 = w._44 = 1; v->SetTransform(D3DTS_WORLD, &w);
    v->Clear(0, 0, D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER, 0x203040, 1, 0); v->BeginScene(); v->SetFVF(D3DFVF_XYZ | D3DFVF_DIFFUSE);
    V q[4] = {{-.6f, -.6f, .5f, 0xffff8000}, {-.6f, .6f, .5f, 0xffff8000}, {.6f, -.6f, .5f, 0xffff8000}, {.6f, .6f, .5f, 0xffff8000}}; v->DrawPrimitiveUP(D3DPT_TRIANGLESTRIP, 2, q, sizeof(V)); v->EndScene();
    if (i == frames - 1) { IDirect3DSurface9 *b, *s; T(v->GetBackBuffer(0, 0, D3DBACKBUFFER_TYPE_MONO, &b)); T(v->CreateOffscreenPlainSurface(size, size, D3DFMT_X8R8G8B8, D3DPOOL_SYSTEMMEM, &s, 0)); T(v->GetRenderTargetData(b, s)); T(s->LockRect(&l, 0, D3DLOCK_READONLY)); mid = ((DWORD *)((char *)l.pBits + size / 2 * l.Pitch))[size / 2]; corner = *(DWORD *)l.pBits; }
    T(v->Present(0, 0, 0, 0)); pump(); if (!i) first = now() - t0, t1 = now();
  }
  result("Direct3D 9", id.Description, mid, corner, first, (now() - t1) / (frames - 1)); DestroyWindow(wnd); return 0;
}
static const char *hlsl = "cbuffer C { float4 a; }; struct O { float4 p : SV_Position; float2 u : TEXCOORD0; }; O vs(uint i : SV_VertexID) { O o; float2 q = float2(i & 1, i >> 1) * 1.2 - 0.6; o.p = float4(q.x * a.x - q.y * a.y, q.x * a.y + q.y * a.x, 0.5, 1); o.u = q; return o; } float4 ps(O o) : SV_Target { float r = length(o.u); return r < 0.3 ? float4(0, 1, 0.5, 1) : float4(1, 0.5 * step(0.3, r), 0, 1); }";
static int d11() {
  double t0 = now(); HMODULE dll = LoadLibraryA("d3d11.dll"), dc = LoadLibraryA("d3dcompiler_47.dll"); if (!dll || !dc) { printf("no d3d11.dll or d3dcompiler_47.dll\n"); return 1; }
  DXGI_SWAP_CHAIN_DESC s = {}; s.BufferDesc.Width = s.BufferDesc.Height = size; s.BufferDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM; s.SampleDesc.Count = 1; s.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; s.BufferCount = 1; s.OutputWindow = make("Direct3D 11"); s.Windowed = 1;
  IDXGISwapChain *c; ID3D11Device *d; ID3D11DeviceContext *x; D3D_FEATURE_LEVEL fl;
  T(((PFN_D3D11_CREATE_DEVICE_AND_SWAP_CHAIN)GetProcAddress(dll, "D3D11CreateDeviceAndSwapChain"))(0, D3D_DRIVER_TYPE_HARDWARE, 0, 0, 0, 0, D3D11_SDK_VERSION, &s, &c, &d, &fl, &x));
  IDXGIDevice *gd; IDXGIAdapter *ga; DXGI_ADAPTER_DESC ad = {}; d->QueryInterface(__uuidof(IDXGIDevice), (void **)&gd); gd->GetAdapter(&ga); ga->GetDesc(&ad); char on[160]; snprintf(on, sizeof on, "%ls, feature level %x", ad.Description, fl);
  pD3DCompile comp = (pD3DCompile)GetProcAddress(dc, "D3DCompile"); ID3DBlob *vb, *pb, *e = 0; if (FAILED(comp(hlsl, strlen(hlsl), 0, 0, 0, "vs", "vs_4_0", 0, 0, &vb, &e)) || FAILED(comp(hlsl, strlen(hlsl), 0, 0, 0, "ps", "ps_4_0", 0, 0, &pb, &e))) { printf("shader: %s\n", e ? (char *)e->GetBufferPointer() : "?"); return 1; }
  ID3D11VertexShader *vs; ID3D11PixelShader *ps; T(d->CreateVertexShader(vb->GetBufferPointer(), vb->GetBufferSize(), 0, &vs)); T(d->CreatePixelShader(pb->GetBufferPointer(), pb->GetBufferSize(), 0, &ps));
  ID3D11Texture2D *bb, *st; T(c->GetBuffer(0, __uuidof(ID3D11Texture2D), (void **)&bb)); ID3D11RenderTargetView *rt; T(d->CreateRenderTargetView(bb, 0, &rt)); D3D11_BUFFER_DESC bd = {16, D3D11_USAGE_DEFAULT, D3D11_BIND_CONSTANT_BUFFER}; ID3D11Buffer *cb; T(d->CreateBuffer(&bd, 0, &cb));
  D3D11_RASTERIZER_DESC rd = {}; rd.FillMode = D3D11_FILL_SOLID; rd.CullMode = D3D11_CULL_NONE; ID3D11RasterizerState *rs; T(d->CreateRasterizerState(&rd, &rs)); double first = 0, t1 = 0; unsigned mid = 0, corner = 0;
  for (int i = 0; i < frames; i++) {
    float a[4] = {cosf(i * .1f), sinf(i * .1f)}, bg[4] = {32 / 255.f, 48 / 255.f, 64 / 255.f, 1}; x->UpdateSubresource(cb, 0, 0, a, 0, 0); D3D11_VIEWPORT vp = {0, 0, (float)size, (float)size, 0, 1}; x->RSSetViewports(1, &vp); x->RSSetState(rs); x->OMSetRenderTargets(1, &rt, 0); x->ClearRenderTargetView(rt, bg);
    x->VSSetShader(vs, 0, 0); x->VSSetConstantBuffers(0, 1, &cb); x->PSSetShader(ps, 0, 0); x->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP); x->Draw(4, 0);
    if (i == frames - 1) { D3D11_TEXTURE2D_DESC td; bb->GetDesc(&td); td.Usage = D3D11_USAGE_STAGING; td.BindFlags = 0; td.CPUAccessFlags = D3D11_CPU_ACCESS_READ; td.MiscFlags = 0; T(d->CreateTexture2D(&td, 0, &st)); x->CopyResource(st, bb); D3D11_MAPPED_SUBRESOURCE m; T(x->Map(st, 0, D3D11_MAP_READ, 0, &m)); mid = ((DWORD *)((char *)m.pData + size / 2 * m.RowPitch))[size / 2]; corner = *(DWORD *)m.pData; }
    T(c->Present(0, 0)); pump(); if (!i) first = now() - t0, t1 = now();
  }
  result("Direct3D 11", on, mid, corner, first, (now() - t1) / (frames - 1)); DestroyWindow(wnd); return 0;
}
static int gl() {
  double t0 = now(); HDC dc = GetDC(make("OpenGL")); PIXELFORMATDESCRIPTOR p = {sizeof p, 1, PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER, PFD_TYPE_RGBA, 32}; p.cDepthBits = 24;
  int f = ChoosePixelFormat(dc, &p); if (!f || !SetPixelFormat(dc, f, &p)) { printf("no pixel format\n"); return 1; } HGLRC r = wglCreateContext(dc); if (!r || !wglMakeCurrent(dc, r)) { printf("no context\n"); return 1; }
  char on[200]; snprintf(on, sizeof on, "%s, %s", glGetString(GL_RENDERER), glGetString(GL_VERSION)); double first = 0, t1 = 0; unsigned mid = 0, corner = 0; glViewport(0, 0, size, size);
  for (int i = 0; i < frames; i++) {
    glClearColor(.125, .1875, .25, 1); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT); glLoadIdentity(); glRotatef(i * 5, 0, 0, 1); glColor3f(1, .5, 0); glBegin(GL_TRIANGLES); glVertex2f(-.7, -.6); glVertex2f(.7, -.6); glVertex2f(0, .8); glEnd();
    if (i == frames - 1) { glReadPixels(size / 2, size / 2, 1, 1, GL_BGRA_EXT, GL_UNSIGNED_BYTE, &mid); glReadPixels(0, 0, 1, 1, GL_BGRA_EXT, GL_UNSIGNED_BYTE, &corner); } SwapBuffers(dc); pump(); if (!i) first = now() - t0, t1 = now();
  }
  result("OpenGL", on, mid, corner, first, (now() - t1) / (frames - 1)); wglMakeCurrent(0, 0); wglDeleteContext(r); DestroyWindow(wnd); return 0;
}
int main(int c, char **v) {
  WNDCLASSA k = {}; k.lpfnWndProc = DefWindowProcA; k.hInstance = GetModuleHandle(0); k.lpszClassName = "t"; RegisterClassA(&k); int bad = 0, any = 0;
  for (int i = 1; i < c; i++) if (!strcmp(v[i], "-n")) frames = atoi(v[++i]); else if (!strcmp(v[i], "-s")) size = atoi(v[++i]);
  for (int i = 1; i < c; i++) { if (!strcmp(v[i], "-n") || !strcmp(v[i], "-s")) { i++; continue; } any = 1; bad += !strcmp(v[i], "9") ? d9() : !strcmp(v[i], "11") ? d11() : gl(); }
  if (!any) bad = d9() + d11() + gl(); return bad;
}
