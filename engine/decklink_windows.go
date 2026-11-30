//go:build windows

package main

import (
	"fmt"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"unsafe"
)

/*
Blackmagic cards read straight through Blackmagic's own interface (the DeckLink API, COM — it comes with the Desktop
Video driver), the way OBS does: the card hands its pictures to the engine itself, no FFmpeg and no pipe in between
(29 Nov: the two cameras through FFmpeg and the Windows driver took about a processor core each).

No cgo and no extra files: the calls go through the objects' function tables, the same way as nvenc_windows.go.
Interface version 12.0 (the one OBS builds with): Desktop Video 12 and newer.

Control calls (find the cards, start, stop) run on one thread of their own with COM set up; the card calls back on
its own threads with each picture (dlCbFrame) and when the signal changes (dlCbFormat).
*/

var (
	ole32          = syscall.NewLazyDLL("ole32.dll")
	oleaut32       = syscall.NewLazyDLL("oleaut32.dll")
	procCoInit     = ole32.NewProc("CoInitializeEx")
	procCoCreate   = ole32.NewProc("CoCreateInstance")
	procSysFreeStr = oleaut32.NewProc("SysFreeString")
)

var (
	clsidDLIterator = mustGUID("BA6C6F44-6DA5-4DCE-94AA-EE2D1372A676")
	iidDLIterator   = mustGUID("50FB36CD-3063-4B73-BDBB-958087F2D8BA")
	iidDLInput      = mustGUID("C21CDB6E-F414-46E4-A636-80A566E0ED37")
	iidDLInputCB    = mustGUID("C6FCE4C9-C4E4-4047-82FB-5D238232A902")
	iidDLAttributes = mustGUID("17D4BF8E-4911-473A-80A0-731CF6FF345B")
	iidUnknown      = mustGUID("00000000-0000-0000-C000-000000000046")
)

const (
	dlFmt8BitYUV       = 0x32767579 // '2vuy' = UYVY
	dlFrameNoInput     = 1 << 31
	dlInputDetect      = 1 << 0
	dlEvModeChanged    = 1 << 0
	dlEvColourChanged  = 1 << 2
	dlDetectedRGB444   = 1 << 1
	dlFieldProgressive = 0x70726F67 // 'prog'
	dlFieldPsF         = 0x70736620 // 'psf '
	dlAttrDetect       = 0x696E6664 // 'infd'
	dlAttrPersistentID = 0x70656964 // 'peid'
	dlAttrVideoIO      = 0x76696F73 // 'vios'
	hrNoInterface      = 0x80004002
	hrAccessDenied     = 0x80070005
)

// IDeckLinkInput's functions, in the order of its table
const (
	inGetDisplayModeIterator = 5
	inEnableVideoInput       = 7
	inDisableVideoInput      = 8
	inStartStreams           = 14
	inStopStreams            = 15
	inPauseStreams           = 16
	inFlushStreams           = 17
	inSetCallback            = 18
)

func mustGUID(s string) *[16]byte {
	h := strings.ReplaceAll(s, "-", "")
	var g [16]byte
	if len(h) != 32 {
		panic("bad GUID " + s)
	}
	b := make([]byte, 16)
	for i := range b {
		v, err := strconv.ParseUint(h[i*2:i*2+2], 16, 8)
		if err != nil {
			panic("bad GUID " + s)
		}
		b[i] = byte(v)
	}
	// Data1, Data2, Data3 are little-endian in memory; Data4 as written
	g[0], g[1], g[2], g[3] = b[3], b[2], b[1], b[0]
	g[4], g[5] = b[5], b[4]
	g[6], g[7] = b[7], b[6]
	copy(g[8:], b[8:])
	return &g
}

// a pointer the driver gave (kept as a number) as a Go pointer, without vet's "misuse of unsafe.Pointer"
func uptr(u uintptr) unsafe.Pointer { return *(*unsafe.Pointer)(unsafe.Pointer(&u)) }

// call function idx of a COM object's table: obj->vtbl[idx](obj, args…)
func vcall(obj uintptr, idx int, a ...uintptr) uintptr {
	vtbl := *(*uintptr)(uptr(obj))
	fn := *(*uintptr)(uptr(vtbl + uintptr(idx)*unsafe.Sizeof(uintptr(0))))
	r, _, _ := syscall.SyscallN(fn, append([]uintptr{obj}, a...)...)
	return r
}

func failed(hr uintptr) bool { return int32(uint32(hr)) < 0 }

func comRelease(obj uintptr) {
	if obj != 0 {
		vcall(obj, 2)
	}
}

// out-parameters live on the heap (never moved), so the driver can write into them whatever the Go stack does meanwhile
type comOut struct {
	p   uintptr
	i64 int64
	i32 int32
	p2  int64
}

var comOutSink atomic.Pointer[comOut]

func newOut() *comOut { o := new(comOut); comOutSink.Store(o); return o }

func comQI(obj uintptr, iid *[16]byte) uintptr {
	o := newOut()
	if failed(vcall(obj, 0, uintptr(unsafe.Pointer(iid)), uintptr(unsafe.Pointer(&o.p)))) {
		return 0
	}
	return o.p
}

// a BSTR the driver made: read, then freed
func bstr(p uintptr) string {
	if p == 0 {
		return ""
	}
	var u []uint16
	for i := uintptr(0); i < 4096; i++ {
		c := *(*uint16)(uptr(p + i*2))
		if c == 0 {
			break
		}
		u = append(u, c)
	}
	procSysFreeStr.Call(p)
	return syscall.UTF16ToString(u)
}

/* ---------- the COM thread ---------- */

var (
	dlOnce sync.Once
	dlq    chan func()
	dlCOM  error
)

// run fn on the thread that has COM set up for the DeckLink calls
func dlDo(fn func()) error {
	dlOnce.Do(func() {
		dlq = make(chan func())
		ready := make(chan error)
		go func() {
			runtime.LockOSThread()
			if err := procCoInit.Find(); err != nil {
				ready <- err
				return
			}
			hr, _, _ := procCoInit.Call(0, 0) // multithreaded: the objects may be used from the card's threads too
			if failed(hr) && uint32(hr) != 0x80010106 {
				ready <- fmt.Errorf("COM could not start (0x%08x)", uint32(hr))
				return
			}
			ready <- nil
			for f := range dlq {
				func() {
					defer func() {
						if r := recover(); r != nil {
							logf("Blackmagic direct: %v", r)
						}
					}()
					f()
				}()
			}
		}()
		dlCOM = <-ready
	})
	if dlCOM != nil {
		return dlCOM
	}
	done := make(chan struct{})
	dlq <- func() { defer close(done); fn() }
	<-done
	return nil
}

/* ---------- finding the cards ---------- */

type dlCard struct {
	Idx     int    `json:"idx"`
	Name    string `json:"name"`
	Model   string `json:"model"`
	PID     int64  `json:"pid,string"`
	Detect  bool   `json:"detect"`
	Capture bool   `json:"capture"`
	dev     uintptr
}

// every DeckLink device (each input of a Duo / Quad is one); dev is released unless keep matches its place in the list
func dlEnum(keep func(c *dlCard) bool) ([]*dlCard, error) {
	o := newOut()
	if err := procCoCreate.Find(); err != nil {
		return nil, err
	}
	hr, _, _ := procCoCreate.Call(uintptr(unsafe.Pointer(clsidDLIterator)), 0, 0x17, uintptr(unsafe.Pointer(iidDLIterator)), uintptr(unsafe.Pointer(&o.p)))
	if failed(hr) || o.p == 0 {
		return nil, fmt.Errorf("Blackmagic Desktop Video (version 12 or newer) is not installed (0x%08x)", uint32(hr))
	}
	it := o.p
	defer comRelease(it)
	var list []*dlCard
	for i := 0; i < 64; i++ {
		d := newOut()
		if vcall(it, 3, uintptr(unsafe.Pointer(&d.p))) != 0 || d.p == 0 {
			break
		}
		c := &dlCard{Idx: i, dev: d.p}
		n := newOut()
		if !failed(vcall(d.p, 4, uintptr(unsafe.Pointer(&n.p)))) {
			c.Name = bstr(n.p)
		}
		n = newOut()
		if !failed(vcall(d.p, 3, uintptr(unsafe.Pointer(&n.p)))) {
			c.Model = bstr(n.p)
		}
		if a := comQI(d.p, iidDLAttributes); a != 0 {
			v := newOut()
			if !failed(vcall(a, 4, dlAttrPersistentID, uintptr(unsafe.Pointer(&v.i64)))) {
				c.PID = v.i64
			}
			v = newOut()
			if !failed(vcall(a, 3, dlAttrDetect, uintptr(unsafe.Pointer(&v.i32)))) {
				c.Detect = v.i32 != 0
			}
			v = newOut()
			if !failed(vcall(a, 4, dlAttrVideoIO, uintptr(unsafe.Pointer(&v.i64)))) {
				c.Capture = v.i64&1 != 0
			} else {
				c.Capture = true
			}
			comRelease(a)
		} else {
			c.Capture = true
		}
		if in := comQI(d.p, iidDLInput); in != 0 {
			comRelease(in)
		} else {
			c.Capture = false
		}
		if keep == nil || !keep(c) {
			comRelease(d.p)
			c.dev = 0
		}
		list = append(list, c)
	}
	return list, nil
}

func dlList() ([]*dlCard, error) {
	var list []*dlCard
	var err error
	if e := dlDo(func() { list, err = dlEnum(nil) }); e != nil {
		return nil, e
	}
	return list, err
}

/* ---------- capturing ---------- */

// the callback object the card calls: a function table and a count, both in memory the Go collector never moves
type dlCBObj struct {
	vtbl uintptr
	ref  int32
}

var (
	dlCBOnce  sync.Once
	dlCBTable [5]uintptr
	dlCBMu    sync.Mutex
	dlCBCaps  = map[uintptr]*dlCapture{}
	dlCBKeep  = map[uintptr]*dlCBObj{}
)

func dlCBInit() {
	dlCBOnce.Do(func() {
		dlCBTable[0] = syscall.NewCallback(func(this, riid, ppv uintptr) uintptr {
			if ppv == 0 {
				return 0x80004003 // E_POINTER
			}
			g := *(*[16]byte)(uptr(riid))
			if g != *iidUnknown && g != *iidDLInputCB {
				*(*uintptr)(uptr(ppv)) = 0
				return hrNoInterface
			}
			*(*uintptr)(uptr(ppv)) = this
			atomic.AddInt32(&(*dlCBObj)(uptr(this)).ref, 1)
			return 0
		})
		dlCBTable[1] = syscall.NewCallback(func(this uintptr) uintptr {
			return uintptr(atomic.AddInt32(&(*dlCBObj)(uptr(this)).ref, 1))
		})
		dlCBTable[2] = syscall.NewCallback(func(this uintptr) uintptr {
			n := atomic.AddInt32(&(*dlCBObj)(uptr(this)).ref, -1)
			if n < 0 {
				n = 0
			}
			return uintptr(n) // (freed by the Go collector once the capture is closed and forgotten)
		})
		dlCBTable[3] = syscall.NewCallback(dlCbFormat)
		dlCBTable[4] = syscall.NewCallback(dlCbFrame)
	})
}

func dlCapOf(this uintptr) *dlCapture {
	dlCBMu.Lock()
	defer dlCBMu.Unlock()
	return dlCBCaps[this]
}

type dlCapture struct {
	card     string
	in, dev  uintptr
	cb       uintptr
	mode     uint32
	flags    uintptr
	closed   atomic.Bool
	onFrame  func(w, h, rowBytes int, pixFmt, flags uint32, data []byte)
	onFormat func(m dlMode, rgb bool) bool
}

func (d *dlCapture) name() string { return d.card }

// IDeckLinkInputCallback::VideoInputFrameArrived (the card's thread)
func dlCbFrame(this, frame, audio uintptr) uintptr {
	defer func() {
		if r := recover(); r != nil {
			logOnce("dl-frame-panic", 30e9, "Blackmagic direct: picture not read: %v", r)
		}
	}()
	d := dlCapOf(this)
	if d == nil || d.closed.Load() || frame == 0 {
		return 0
	}
	w, h, rb := int(int32(uint32(vcall(frame, 3)))), int(int32(uint32(vcall(frame, 4)))), int(int32(uint32(vcall(frame, 5))))
	pf, fl := uint32(vcall(frame, 6)), uint32(vcall(frame, 7))
	if fl&dlFrameNoInput != 0 || w <= 0 || h <= 0 || rb <= 0 {
		d.onFrame(w, h, rb, pf, fl, nil)
		return 0
	}
	o := newOut()
	if failed(vcall(frame, 8, uintptr(unsafe.Pointer(&o.p)))) || o.p == 0 {
		return 0
	}
	d.onFrame(w, h, rb, pf, fl, unsafe.Slice((*byte)(uptr(o.p)), rb*h))
	return 0
}

// a display mode's size, rate and kind
func dlModeInfo(m uintptr) dlMode {
	var r dlMode
	n := newOut()
	if !failed(vcall(m, 3, uintptr(unsafe.Pointer(&n.p)))) {
		r.Name = bstr(n.p)
	}
	r.Code = uint32(vcall(m, 4))
	r.W, r.H = int(int32(uint32(vcall(m, 5)))), int(int32(uint32(vcall(m, 6))))
	t := newOut()
	if !failed(vcall(m, 7, uintptr(unsafe.Pointer(&t.i64)), uintptr(unsafe.Pointer(&t.p2)))) && t.i64 > 0 {
		r.Fps = float64(t.p2) / float64(t.i64)
	}
	fd := uint32(vcall(m, 8))
	r.Progressive = fd == dlFieldProgressive || fd == dlFieldPsF
	return r
}

// IDeckLinkInputCallback::VideoInputFormatChanged (the card's thread): another signal at the input
func dlCbFormat(this, events, mode, flags uintptr) uintptr {
	defer func() {
		if r := recover(); r != nil {
			logOnce("dl-format-panic", 30e9, "Blackmagic direct: signal change not handled: %v", r)
		}
	}()
	d := dlCapOf(this)
	if d == nil || d.closed.Load() || mode == 0 {
		return 0
	}
	m := dlModeInfo(mode)
	rgb := uint32(events)&dlEvColourChanged != 0 && uint32(flags)&dlDetectedRGB444 != 0
	if !d.onFormat(m, rgb) || uint32(events)&dlEvModeChanged == 0 || m.Code == d.mode {
		return 0
	}
	// the same kind of picture at another rate: capture that (as OBS does, from right here)
	vcall(d.in, inPauseStreams)
	if failed(vcall(d.in, inEnableVideoInput, uintptr(m.Code), dlFmt8BitYUV, d.flags)) {
		logf("Blackmagic direct %s: could not switch to %s", d.card, m.Name)
		return 0
	}
	d.mode = m.Code
	vcall(d.in, inFlushStreams)
	vcall(d.in, inStartStreams)
	return 0
}

// the card's display mode for w×h at fps, progressive
func dlFindMode(in uintptr, w, h int, fps float64) (dlMode, bool) {
	o := newOut()
	if failed(vcall(in, inGetDisplayModeIterator, uintptr(unsafe.Pointer(&o.p)))) || o.p == 0 {
		return dlMode{}, false
	}
	defer comRelease(o.p)
	for i := 0; i < 256; i++ {
		m := newOut()
		if vcall(o.p, 3, uintptr(unsafe.Pointer(&m.p))) != 0 || m.p == 0 {
			break
		}
		info := dlModeInfo(m.p)
		comRelease(m.p)
		if info.W == w && info.H == h && info.Progressive && abs(info.Fps-fps) < 0.01 {
			return info, true
		}
	}
	return dlMode{}, false
}

/*
start capturing: the card (by its persistent id, else its place in the list), its w×h progressive mode at fps,
8-bit YUV. permanent: trying again will not help (no driver, no such card, no such format) — use the other way.
*/
func dlOpen(want dlWant, w, h int, fps float64, onFrame func(w, h, rowBytes int, pixFmt, flags uint32, data []byte), onFormat func(m dlMode, rgb bool) bool) (dlCap, bool, error) {
	var d *dlCapture
	var perm bool
	var err error
	e := dlDo(func() {
		var pick *dlCard
		list, e := dlEnum(func(c *dlCard) bool {
			return (want.PID != 0 && c.PID == want.PID) || (want.PID == 0 && c.Idx == want.Idx)
		})
		if e != nil {
			perm, err = true, e
			return
		}
		for _, c := range list {
			if c.dev != 0 {
				if pick == nil {
					pick = c
				} else {
					comRelease(c.dev)
				}
			}
		}
		if pick == nil {
			perm, err = true, fmt.Errorf("the Blackmagic device “%s” was not found", want.Name)
			return
		}
		in := comQI(pick.dev, iidDLInput)
		if in == 0 {
			comRelease(pick.dev)
			perm, err = true, fmt.Errorf("%s cannot capture", pick.Name)
			return
		}
		m, ok := dlFindMode(in, w, h, fps)
		if !ok {
			comRelease(in)
			comRelease(pick.dev)
			perm, err = true, fmt.Errorf("%s has no %d×%d at %g progressive", pick.Name, w, h, fps)
			return
		}
		d, err = dlStart(in, pick.dev, pick.Name, m, pick.Detect, onFrame, onFormat)
	})
	if e != nil {
		return nil, true, e
	}
	if err != nil {
		return nil, perm, err
	}
	return d, false, nil
}

// SetCallback, EnableVideoInput, StartStreams on an input (in, dev: released on failure or close)
func dlStart(in, dev uintptr, card string, m dlMode, detect bool, onFrame func(w, h, rowBytes int, pixFmt, flags uint32, data []byte), onFormat func(m dlMode, rgb bool) bool) (*dlCapture, error) {
	dlCBInit()
	obj := &dlCBObj{vtbl: uintptr(unsafe.Pointer(&dlCBTable[0])), ref: 1}
	this := uintptr(unsafe.Pointer(obj))
	d := &dlCapture{card: card, in: in, dev: dev, cb: this, mode: m.Code, onFrame: onFrame, onFormat: onFormat}
	if detect {
		d.flags = dlInputDetect
	}
	dlCBMu.Lock()
	dlCBCaps[this], dlCBKeep[this] = d, obj
	dlCBMu.Unlock()
	fail := func(what string, hr uintptr) (*dlCapture, error) {
		d.closeNow()
		if uint32(hr) == hrAccessDenied {
			return nil, fmt.Errorf("%s is in use by another program", card)
		}
		return nil, fmt.Errorf("%s: %s failed (0x%08x)", card, what, uint32(hr))
	}
	if hr := vcall(in, inSetCallback, this); failed(hr) {
		return fail("setting the callback", hr)
	}
	if hr := vcall(in, inEnableVideoInput, uintptr(m.Code), dlFmt8BitYUV, d.flags); failed(hr) {
		return fail("starting the input as "+m.Name, hr)
	}
	if hr := vcall(in, inStartStreams); failed(hr) {
		return fail("starting the pictures", hr)
	}
	return d, nil
}

// stop and let go of the card (COM thread)
func (d *dlCapture) closeNow() {
	if d.closed.Swap(true) {
		return
	}
	vcall(d.in, inStopStreams)
	vcall(d.in, inSetCallback, 0)
	vcall(d.in, inDisableVideoInput)
	comRelease(d.in)
	comRelease(d.dev)
	dlCBMu.Lock()
	delete(dlCBCaps, d.cb)
	delete(dlCBKeep, d.cb)
	dlCBMu.Unlock()
}

func (d *dlCapture) close() {
	if d.closed.Load() {
		return
	}
	if dlDo(d.closeNow) != nil {
		d.closeNow()
	}
}
