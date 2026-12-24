/*
 * dcomp.dll: as much of DirectComposition as the WebView2 runtime needs to show anything.
 *
 * Chromium on Windows hands even pictures that the processor has drawn to the system as a swap chain, on a visual, on the target
 * of a window.  Wine has none of the three: DCompositionCreateDevice fails, and so does CreateSwapChainForComposition of dxgi.
 * Here a swap chain is a texture; when it is presented and hangs in the tree of a window, what has changed is copied into that
 * window with GDI.  There are no transforms, effects, animations or several layers: visuals below others are drawn in their order.
 *
 * distro/files/usr/bin/webview2 puts this into system32 and tells Wine to use it for msedgewebview2.exe alone.
 */
/* built with the headers of Wine and without a C library, see distro/build.d/wine.sh */
#define INITGUID
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <dcomp.h>

static const GUID ID_Device = { 0xc37ea93a, 0xe7aa, 0x450d, { 0xb1, 0x6f, 0x97, 0x46, 0xcb, 0x04, 0x07, 0xf3 } }, ID_Target = { 0xeacdd04c, 0x117e, 0x4e17, { 0x88, 0xf4, 0xd1, 0xb1, 0x2b, 0x0e, 0x3d, 0x89 } },
	ID_Visual = { 0x4d93059d, 0x097b, 0x4651, { 0x9a, 0x60, 0xf0, 0xf2, 0x51, 0x16, 0xe2, 0xf3 } }, ID_Unknown = { 0, 0, 0, { 0xc0, 0, 0, 0, 0, 0, 0, 0x46 } };

static void *grab(SIZE_T n) { return HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, n); }
void *operator new(size_t n) { return grab(n); }
void operator delete(void *p) noexcept { HeapFree(GetProcessHeap(), 0, p); }
void operator delete(void *p, size_t) noexcept { HeapFree(GetProcessHeap(), 0, p); }
extern "C" void __cxa_pure_virtual() { TerminateProcess(GetCurrentProcess(), 3); }
extern "C" void *memset(void *p, int c, size_t n) { void *r = p; __asm__ volatile("rep stosb" : "+D"(p), "+c"(n) : "a"(c) : "memory"); return r; }
extern "C" void *memcpy(void *a, const void *b, size_t n) { void *r = a; __asm__ volatile("rep movsb" : "+D"(a), "+S"(b), "+c"(n) :: "memory"); return r; }

static CRITICAL_SECTION lock;
struct Locked { Locked() { EnterCriticalSection(&lock); } ~Locked() { LeaveCriticalSection(&lock); } };
template <class T> static void drop(T *&p) { if (p) { T *q = p; p = 0; q->Release(); } }

#define COUNTED \
	LONG refs = 1; \
	ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&refs); } \
	ULONG STDMETHODCALLTYPE Release() override { LONG n = InterlockedDecrement(&refs); if (!n) delete this; return n; }
#define NOT override { return E_NOTIMPL; }
#define FINE override { return S_OK; }

/* ---- the swap chain: one texture, and a copy of it that the processor can read */
static const GUID IID_Chain = { 0x5a1c7f0e, 0x2f64, 0x4f0a, { 0x9b, 0x33, 0x56, 0x45, 0x53, 0x50, 0x45, 0x52 } };
struct Chain : IDXGISwapChain1 {
	ID3D11Device *dev; ID3D11DeviceContext *ctx = 0; IDXGIFactory2 *factory; ID3D11Texture2D *pic = 0, *copy = 0; DXGI_SWAP_CHAIN_DESC1 d; HWND win = 0; UINT count = 0; bool shown = false; DXGI_RGBA back = {};

	Chain(ID3D11Device *v, IDXGIFactory2 *f, const DXGI_SWAP_CHAIN_DESC1 *s) : dev(v), factory(f), d(*s) { dev->AddRef(); factory->AddRef(); dev->GetImmediateContext(&ctx); }
	~Chain() { drop(pic); drop(copy); drop(ctx); drop(dev); drop(factory); }
	COUNTED
	HRESULT make()
	{
		D3D11_TEXTURE2D_DESC t = { d.Width ? d.Width : 1, d.Height ? d.Height : 1, 1, 1, d.Format ? d.Format : DXGI_FORMAT_B8G8R8A8_UNORM, { 1, 0 }, D3D11_USAGE_DEFAULT, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE, 0, 0 };
		HRESULT r = dev->CreateTexture2D(&t, 0, &pic);

		if (FAILED(r)) return r;
		t.Usage = D3D11_USAGE_STAGING; t.BindFlags = 0; t.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
		return dev->CreateTexture2D(&t, 0, &copy);
	}
	void show(const RECT *l, UINT n)
	{
		RECT all = { 0, 0, (LONG)d.Width, (LONG)d.Height };
		D3D11_MAPPED_SUBRESOURCE m;
		HDC dc;

		if (!win || !pic) return;
		if (!l || !n) { l = &all; n = 1; }
		for (UINT i = 0; i < n; i++) { D3D11_BOX b = { (UINT)l[i].left, (UINT)l[i].top, 0, (UINT)l[i].right, (UINT)l[i].bottom, 1 }; ctx->CopySubresourceRegion(copy, 0, b.left, b.top, 0, pic, 0, &b); }
		if (FAILED(ctx->Map(copy, 0, D3D11_MAP_READ, 0, &m))) return;
		if ((dc = GetDC(win))) {
			for (UINT i = 0; i < n; i++) {
				int w = l[i].right - l[i].left, h = l[i].bottom - l[i].top;
				BITMAPINFO bi = { { sizeof(BITMAPINFOHEADER), (LONG)(m.RowPitch / 4), -h, 1, 32, BI_RGB } };

				SetDIBitsToDevice(dc, l[i].left, l[i].top, w, h, l[i].left, 0, 0, h, (char *)m.pData + (SIZE_T)m.RowPitch * l[i].top, &bi, DIB_RGB_COLORS);
			}
			GdiFlush(); GetPixel(dc, 0, 0); ReleaseDC(win, dc);		/* Wine keeps what is drawn until somebody asks for messages or, as here, for a pixel */
		}
		ctx->Unmap(copy, 0);
	}
	void into(HWND h) { bool fresh = h != win; win = h; if (fresh && shown) show(0, 0); }

	HRESULT STDMETHODCALLTYPE QueryInterface(REFIID i, void **p) override
	{
		if (i == ID_Unknown || i == IID_IDXGIObject || i == IID_IDXGIDeviceSubObject || i == IID_IDXGISwapChain || i == IID_IDXGISwapChain1 || i == IID_Chain) { *p = this; AddRef(); return S_OK; }
		*p = 0; return E_NOINTERFACE;
	}
	HRESULT STDMETHODCALLTYPE SetPrivateData(REFGUID, UINT, const void *) FINE
	HRESULT STDMETHODCALLTYPE SetPrivateDataInterface(REFGUID, const IUnknown *) FINE
	HRESULT STDMETHODCALLTYPE GetPrivateData(REFGUID, UINT *, void *) override { return DXGI_ERROR_NOT_FOUND; }
	HRESULT STDMETHODCALLTYPE GetParent(REFIID i, void **p) override { return factory->QueryInterface(i, p); }
	HRESULT STDMETHODCALLTYPE GetDevice(REFIID i, void **p) override { return dev->QueryInterface(i, p); }
	HRESULT STDMETHODCALLTYPE Present(UINT a, UINT f) override { return Present1(a, f, 0); }
	HRESULT STDMETHODCALLTYPE Present1(UINT, UINT flags, const DXGI_PRESENT_PARAMETERS *p) override
	{
		if (flags & DXGI_PRESENT_TEST) return S_OK;
		Locked l; count++; shown = true; show(p ? p->pDirtyRects : 0, p ? p->DirtyRectsCount : 0); return S_OK;
	}
	HRESULT STDMETHODCALLTYPE GetBuffer(UINT, REFIID i, void **p) override { return pic->QueryInterface(i, p); }
	HRESULT STDMETHODCALLTYPE SetFullscreenState(BOOL, IDXGIOutput *) FINE
	HRESULT STDMETHODCALLTYPE GetFullscreenState(BOOL *b, IDXGIOutput **o) override { if (b) *b = FALSE; if (o) *o = 0; return S_OK; }
	HRESULT STDMETHODCALLTYPE GetDesc(DXGI_SWAP_CHAIN_DESC *o) override { *o = {}; o->BufferDesc.Width = d.Width; o->BufferDesc.Height = d.Height; o->BufferDesc.Format = d.Format; o->SampleDesc = d.SampleDesc; o->BufferUsage = d.BufferUsage; o->BufferCount = d.BufferCount; o->OutputWindow = win; o->Windowed = TRUE; o->SwapEffect = d.SwapEffect; o->Flags = d.Flags; return S_OK; }
	HRESULT STDMETHODCALLTYPE ResizeBuffers(UINT n, UINT w, UINT h, DXGI_FORMAT f, UINT flags) override { Locked l; drop(pic); drop(copy); if (n) d.BufferCount = n; d.Width = w; d.Height = h; if (f) d.Format = f; d.Flags = flags; return make(); }
	HRESULT STDMETHODCALLTYPE ResizeTarget(const DXGI_MODE_DESC *) FINE
	HRESULT STDMETHODCALLTYPE GetContainingOutput(IDXGIOutput **o) override { *o = 0; return DXGI_ERROR_UNSUPPORTED; }
	HRESULT STDMETHODCALLTYPE GetFrameStatistics(DXGI_FRAME_STATISTICS *s) override { *s = {}; return DXGI_ERROR_FRAME_STATISTICS_DISJOINT; }
	HRESULT STDMETHODCALLTYPE GetLastPresentCount(UINT *n) override { *n = count; return S_OK; }
	HRESULT STDMETHODCALLTYPE GetDesc1(DXGI_SWAP_CHAIN_DESC1 *o) override { *o = d; return S_OK; }
	HRESULT STDMETHODCALLTYPE GetFullscreenDesc(DXGI_SWAP_CHAIN_FULLSCREEN_DESC *o) override { *o = {}; o->Windowed = TRUE; return S_OK; }
	HRESULT STDMETHODCALLTYPE GetHwnd(HWND *) override { return DXGI_ERROR_INVALID_CALL; }
	HRESULT STDMETHODCALLTYPE GetCoreWindow(REFIID, void **p) override { *p = 0; return DXGI_ERROR_INVALID_CALL; }
	BOOL STDMETHODCALLTYPE IsTemporaryMonoSupported() override { return FALSE; }
	HRESULT STDMETHODCALLTYPE GetRestrictToOutput(IDXGIOutput **o) override { *o = 0; return S_OK; }
	HRESULT STDMETHODCALLTYPE SetBackgroundColor(const DXGI_RGBA *c) override { back = *c; return S_OK; }
	HRESULT STDMETHODCALLTYPE GetBackgroundColor(DXGI_RGBA *c) override { *c = back; return S_OK; }
	HRESULT STDMETHODCALLTYPE SetRotation(DXGI_MODE_ROTATION) FINE
	HRESULT STDMETHODCALLTYPE GetRotation(DXGI_MODE_ROTATION *r) override { *r = DXGI_MODE_ROTATION_IDENTITY; return S_OK; }
};
static HRESULT STDMETHODCALLTYPE for_composition(IDXGIFactory2 *f, IUnknown *u, const DXGI_SWAP_CHAIN_DESC1 *d, IDXGIOutput *, IDXGISwapChain1 **out)
{
	ID3D11Device *v; *out = 0;
	if (FAILED(u->QueryInterface(IID_ID3D11Device, (void **)&v))) return DXGI_ERROR_UNSUPPORTED;
	Chain *c = new Chain(v, f, d); HRESULT r = c->make(); v->Release();
	if (FAILED(r)) c->Release(); else *out = c;
	return r;
}
/* All factories share dxgi's table of functions, and that has to learn this one; it is the 24th */
static void teach()
{
	HMODULE m = LoadLibraryW(L"dxgi.dll"); auto make = m ? (HRESULT(WINAPI *)(REFIID, void **))(void *)GetProcAddress(m, "CreateDXGIFactory1") : 0;
	IDXGIFactory2 *f; DWORD old;
	if (!make || FAILED(make(IID_IDXGIFactory2, (void **)&f))) return;
	void **t = *(void ***)f + 24;
	if (*t != (void *)for_composition && VirtualProtect(t, sizeof(*t), PAGE_READWRITE, &old)) { *t = (void *)for_composition; VirtualProtect(t, sizeof(*t), old, &old); }
	f->Release();
}

/* ---- visuals and targets */
struct Visual : IDCompositionVisual {
	IUnknown *content = 0; Visual *kids[32]; int n = 0;
	~Visual() { drop(content); for (int i = 0; i < n; i++) kids[i]->Release(); }
	COUNTED
	void into(HWND h) { Chain *c; if (content && SUCCEEDED(content->QueryInterface(IID_Chain, (void **)&c))) { c->into(h); c->Release(); } for (int i = 0; i < n; i++) kids[i]->into(h); }
	HRESULT STDMETHODCALLTYPE QueryInterface(REFIID i, void **p) override { if (i == ID_Unknown || i == ID_Visual) { *p = this; AddRef(); return S_OK; } *p = 0; return E_NOINTERFACE; }
	HRESULT STDMETHODCALLTYPE SetOffsetX(float) FINE
	HRESULT STDMETHODCALLTYPE SetOffsetXAnimation(IDCompositionAnimation *) FINE
	HRESULT STDMETHODCALLTYPE SetOffsetY(float) FINE
	HRESULT STDMETHODCALLTYPE SetOffsetYAnimation(IDCompositionAnimation *) FINE
	HRESULT STDMETHODCALLTYPE SetTransform(const D2D_MATRIX_3X2_F *) FINE
	HRESULT STDMETHODCALLTYPE SetTransformObject(IDCompositionTransform *) FINE
	HRESULT STDMETHODCALLTYPE SetTransformParent(IDCompositionVisual *) FINE
	HRESULT STDMETHODCALLTYPE SetEffect(IDCompositionEffect *) FINE
	HRESULT STDMETHODCALLTYPE SetBitmapInterpolationMode(DCOMPOSITION_BITMAP_INTERPOLATION_MODE) FINE
	HRESULT STDMETHODCALLTYPE SetBorderMode(DCOMPOSITION_BORDER_MODE) FINE
	HRESULT STDMETHODCALLTYPE SetClip(const D2D_RECT_F *) FINE
	HRESULT STDMETHODCALLTYPE SetClipObject(IDCompositionClip *) FINE
	HRESULT STDMETHODCALLTYPE SetContent(IUnknown *u) override { Locked l; if (u) u->AddRef(); drop(content); content = u; return S_OK; }
	HRESULT STDMETHODCALLTYPE AddVisual(IDCompositionVisual *v, BOOL above, IDCompositionVisual *ref) override
	{
		Locked l; int at = above ? n : 0; if (!v || n == 32) return E_INVALIDARG;
		if (ref) for (int i = 0; i < n; i++) if (kids[i] == ref) at = i + (above ? 1 : 0);
		for (int i = n++; i > at; i--) kids[i] = kids[i - 1];
		kids[at] = (Visual *)v; v->AddRef(); return S_OK;
	}
	HRESULT STDMETHODCALLTYPE RemoveVisual(IDCompositionVisual *v) override { Locked l; for (int i = 0; i < n; i++) if (kids[i] == v) { for (n--; i < n; i++) kids[i] = kids[i + 1]; v->Release(); return S_OK; } return E_INVALIDARG; }
	HRESULT STDMETHODCALLTYPE RemoveAllVisuals() override { Locked l; while (n) kids[--n]->Release(); return S_OK; }
	HRESULT STDMETHODCALLTYPE SetCompositeMode(DCOMPOSITION_COMPOSITE_MODE) FINE
};
struct Target;
static Target *targets;
struct Target : IDCompositionTarget {
	HWND win; Visual *root = 0; Target *next;
	Target(HWND h) : win(h) { Locked l; next = targets; targets = this; }
	~Target() { Locked l; for (Target **p = &targets; *p; p = &(*p)->next) if (*p == this) { *p = next; break; } drop(root); }
	COUNTED
	HRESULT STDMETHODCALLTYPE QueryInterface(REFIID i, void **p) override { if (i == ID_Unknown || i == ID_Target) { *p = this; AddRef(); return S_OK; } *p = 0; return E_NOINTERFACE; }
	HRESULT STDMETHODCALLTYPE SetRoot(IDCompositionVisual *v) override { Locked l; if (v) v->AddRef(); drop(root); root = (Visual *)v; return S_OK; }
};
struct Device : IDCompositionDevice {
	COUNTED
	HRESULT STDMETHODCALLTYPE QueryInterface(REFIID i, void **p) override { if (i == ID_Unknown || i == ID_Device) { *p = this; AddRef(); return S_OK; } *p = 0; return E_NOINTERFACE; }
	HRESULT STDMETHODCALLTYPE Commit() override { Locked l; for (Target *t = targets; t; t = t->next) if (t->root) t->root->into(t->win); return S_OK; }
	HRESULT STDMETHODCALLTYPE WaitForCommitCompletion() FINE
	HRESULT STDMETHODCALLTYPE GetFrameStatistics(DCOMPOSITION_FRAME_STATISTICS *s) override { *s = {}; QueryPerformanceCounter(&s->currentTime); QueryPerformanceFrequency(&s->timeFrequency); s->lastFrameTime = s->nextEstimatedFrameTime = s->currentTime; s->currentCompositionRate = { 60, 1 }; return S_OK; }
	HRESULT STDMETHODCALLTYPE CreateTargetForHwnd(HWND h, BOOL, IDCompositionTarget **t) override { SetWindowLongW(h, GWL_EXSTYLE, GetWindowLongW(h, GWL_EXSTYLE) & ~(WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP)); *t = new Target(h); return S_OK; }	/* else GDI would draw in vain */
	HRESULT STDMETHODCALLTYPE CreateVisual(IDCompositionVisual **v) override { *v = new Visual; return S_OK; }
	HRESULT STDMETHODCALLTYPE CreateSurface(UINT, UINT, DXGI_FORMAT, DXGI_ALPHA_MODE, IDCompositionSurface **) NOT
	HRESULT STDMETHODCALLTYPE CreateVirtualSurface(UINT, UINT, DXGI_FORMAT, DXGI_ALPHA_MODE, IDCompositionVirtualSurface **) NOT
	HRESULT STDMETHODCALLTYPE CreateSurfaceFromHandle(HANDLE, IUnknown **) NOT
	HRESULT STDMETHODCALLTYPE CreateSurfaceFromHwnd(HWND, IUnknown **) NOT
	HRESULT STDMETHODCALLTYPE CreateTranslateTransform(IDCompositionTranslateTransform **) NOT
	HRESULT STDMETHODCALLTYPE CreateScaleTransform(IDCompositionScaleTransform **) NOT
	HRESULT STDMETHODCALLTYPE CreateRotateTransform(IDCompositionRotateTransform **) NOT
	HRESULT STDMETHODCALLTYPE CreateSkewTransform(IDCompositionSkewTransform **) NOT
	HRESULT STDMETHODCALLTYPE CreateMatrixTransform(IDCompositionMatrixTransform **) NOT
	HRESULT STDMETHODCALLTYPE CreateTransformGroup(IDCompositionTransform **, UINT, IDCompositionTransform **) NOT
	HRESULT STDMETHODCALLTYPE CreateTranslateTransform3D(IDCompositionTranslateTransform3D **) NOT
	HRESULT STDMETHODCALLTYPE CreateScaleTransform3D(IDCompositionScaleTransform3D **) NOT
	HRESULT STDMETHODCALLTYPE CreateRotateTransform3D(IDCompositionRotateTransform3D **) NOT
	HRESULT STDMETHODCALLTYPE CreateMatrixTransform3D(IDCompositionMatrixTransform3D **) NOT
	HRESULT STDMETHODCALLTYPE CreateTransform3DGroup(IDCompositionTransform3D **, UINT, IDCompositionTransform3D **) NOT
	HRESULT STDMETHODCALLTYPE CreateEffectGroup(IDCompositionEffectGroup **) NOT
	HRESULT STDMETHODCALLTYPE CreateRectangleClip(IDCompositionRectangleClip **) NOT
	HRESULT STDMETHODCALLTYPE CreateAnimation(IDCompositionAnimation **) NOT
	HRESULT STDMETHODCALLTYPE CheckDeviceState(BOOL *ok) override { *ok = TRUE; return S_OK; }
};

extern "C" __declspec(dllexport) HRESULT WINAPI DCompositionCreateDevice(IDXGIDevice *, REFIID i, void **p)
{
	*p = 0; if (i != ID_Device) return E_NOINTERFACE;		/* the newer kinds would ask for more */
	teach(); *p = new Device; return S_OK;
}
extern "C" __declspec(dllexport) HRESULT WINAPI DCompositionCreateDevice2(IUnknown *, REFIID, void **p) { *p = 0; return E_NOTIMPL; }
extern "C" __declspec(dllexport) HRESULT WINAPI DCompositionCreateDevice3(IUnknown *, REFIID, void **p) { *p = 0; return E_NOTIMPL; }
extern "C" __declspec(dllexport) HRESULT WINAPI DCompositionCreateSurfaceHandle(DWORD, SECURITY_ATTRIBUTES *, HANDLE *h) { *h = 0; return E_NOTIMPL; }
extern "C" BOOL WINAPI start(HINSTANCE h, DWORD why, void *) { if (why == DLL_PROCESS_ATTACH) { InitializeCriticalSection(&lock); DisableThreadLibraryCalls(h); } return TRUE; }
