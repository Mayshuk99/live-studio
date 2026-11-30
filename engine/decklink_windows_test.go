//go:build windows

package main

import (
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

/*
The Blackmagic direct way against a pretend card: COM objects made here with the same function tables as the
driver's (IDeckLinkInput, a display mode and its iterator, video frames). The real code calls into them and is
called back exactly as by the driver — from another thread — so the calling convention, the callback object, the
picture reading and the signal change are all checked on Windows without a card (the build machine has none).
*/

var procSysAllocStr = oleaut32.NewProc("SysAllocString")

type fakeObj struct{ vtbl uintptr }

var (
	fkMu      sync.Mutex
	fkKeep    []any
	fkCB      uintptr
	fkEnabled []uint32
	fkStarts  int32
	fkStops   int32
	fkPauses  int32
	fkFlushes int32
	fkFrames  sync.WaitGroup
	fkModes   []fkMode
	fkModeIt  int
	fkPix     []byte
)

type fkMode struct {
	code       uint32
	name       string
	w, h       int
	dur, scale int64
	field      uint32
}

func fkTable(n int, fns map[int]any) *[64]uintptr {
	var t [64]uintptr
	notImpl := syscall.NewCallback(func(this uintptr) uintptr { return 0x80004001 })
	for i := 0; i < n; i++ {
		t[i] = notImpl
	}
	t[0] = syscall.NewCallback(func(this, riid, ppv uintptr) uintptr { *(*uintptr)(uptr(ppv)) = this; return 0 })
	t[1] = syscall.NewCallback(func(this uintptr) uintptr { return 1 })
	t[2] = syscall.NewCallback(func(this uintptr) uintptr { return 0 })
	for i, f := range fns {
		t[i] = syscall.NewCallback(f)
	}
	fkMu.Lock()
	fkKeep = append(fkKeep, &t)
	fkMu.Unlock()
	return &t
}

func fkNew(t *[64]uintptr) uintptr {
	o := &fakeObj{vtbl: uintptr(unsafe.Pointer(&t[0]))}
	fkMu.Lock()
	fkKeep = append(fkKeep, o)
	fkMu.Unlock()
	return uintptr(unsafe.Pointer(o))
}

func fkBSTR(s string) uintptr {
	u, _ := syscall.UTF16PtrFromString(s)
	p, _, _ := procSysAllocStr.Call(uintptr(unsafe.Pointer(u)))
	return p
}

var fkModeTable, fkFrameTable, fkIterTable, fkInputTable *[64]uintptr
var fkModeObjs = map[uintptr]fkMode{}

func fkModeObj(m fkMode) uintptr {
	o := fkNew(fkModeTable)
	fkMu.Lock()
	fkModeObjs[o] = m
	fkMu.Unlock()
	return o
}

func fkModeOf(this uintptr) fkMode { fkMu.Lock(); defer fkMu.Unlock(); return fkModeObjs[this] }

func fkSetup() {
	fkModeTable = fkTable(10, map[int]any{
		3: func(this, out uintptr) uintptr { *(*uintptr)(uptr(out)) = fkBSTR(fkModeOf(this).name); return 0 },
		4: func(this uintptr) uintptr { return uintptr(fkModeOf(this).code) },
		5: func(this uintptr) uintptr { return uintptr(fkModeOf(this).w) },
		6: func(this uintptr) uintptr { return uintptr(fkModeOf(this).h) },
		7: func(this, dur, scale uintptr) uintptr {
			m := fkModeOf(this)
			*(*int64)(uptr(dur)), *(*int64)(uptr(scale)) = m.dur, m.scale
			return 0
		},
		8: func(this uintptr) uintptr { return uintptr(fkModeOf(this).field) },
		9: func(this uintptr) uintptr { return 0 },
	})
	fkIterTable = fkTable(4, map[int]any{
		3: func(this, out uintptr) uintptr {
			if fkModeIt >= len(fkModes) {
				*(*uintptr)(uptr(out)) = 0
				return 1 // S_FALSE
			}
			*(*uintptr)(uptr(out)) = fkModeObj(fkModes[fkModeIt])
			fkModeIt++
			return 0
		},
	})
	fkFrameTable = fkTable(13, map[int]any{
		3: func(this uintptr) uintptr { return 1920 },
		4: func(this uintptr) uintptr { return 1080 },
		5: func(this uintptr) uintptr { return 3840 },
		6: func(this uintptr) uintptr { return dlFmt8BitYUV },
		7: func(this uintptr) uintptr { return 0 },
		8: func(this, out uintptr) uintptr { *(*uintptr)(uptr(out)) = uintptr(unsafe.Pointer(&fkPix[0])); return 0 },
	})
	fkInputTable = fkTable(20, map[int]any{
		inGetDisplayModeIterator: func(this, out uintptr) uintptr { fkModeIt = 0; *(*uintptr)(uptr(out)) = fkNew(fkIterTable); return 0 },
		inEnableVideoInput: func(this, mode, pf, flags uintptr) uintptr {
			fkMu.Lock()
			fkEnabled = append(fkEnabled, uint32(mode))
			fkMu.Unlock()
			if uint32(pf) != dlFmt8BitYUV {
				return 0x80004005
			}
			return 0
		},
		inDisableVideoInput: func(this uintptr) uintptr { return 0 },
		inStartStreams: func(this uintptr) uintptr {
			if atomic.AddInt32(&fkStarts, 1) == 1 {
				fkFrames.Add(1)
				go fkCard() // the card's own thread
			}
			return 0
		},
		inStopStreams:  func(this uintptr) uintptr { atomic.AddInt32(&fkStops, 1); return 0 },
		inPauseStreams: func(this uintptr) uintptr { atomic.AddInt32(&fkPauses, 1); return 0 },
		inFlushStreams: func(this uintptr) uintptr { atomic.AddInt32(&fkFlushes, 1); return 0 },
		inSetCallback: func(this, cb uintptr) uintptr {
			if cb != 0 { // the driver asks the callback for its interface, as the real one may
				o := newOut()
				if failed(vcall(cb, 0, uintptr(unsafe.Pointer(iidDLInputCB)), uintptr(unsafe.Pointer(&o.p)))) || o.p != cb {
					return 0x80004002
				}
				vcall(cb, 2)
			}
			fkMu.Lock()
			fkCB = cb
			fkMu.Unlock()
			return 0
		},
	})
}

// the pretend card: a signal change to 1080p50, then 10 pictures, from its own thread
func fkCard() {
	defer fkFrames.Done()
	fkMu.Lock()
	cb := fkCB
	fkMu.Unlock()
	vcall(cb, 3, dlEvModeChanged, fkModeObj(fkModes[1]), 1)
	frame := fkNew(fkFrameTable)
	for i := 0; i < 10; i++ {
		vcall(cb, 4, frame, 0)
	}
}

func TestDeckLinkDirect(t *testing.T) {
	fkSetup()
	fkModes = []fkMode{
		{code: 0x48703539, name: "1080p59.94", w: 1920, h: 1080, dur: 1001, scale: 60000, field: dlFieldProgressive},
		{code: 0x48703530, name: "1080p50", w: 1920, h: 1080, dur: 1000, scale: 50000, field: dlFieldProgressive},
		{code: 0x48693539, name: "1080i59.94", w: 1920, h: 1080, dur: 1001, scale: 30000, field: 0x75707072},
	}
	fkPix = make([]byte, 3840*1080)
	for i := 0; i < len(fkPix); i += 4 {
		fkPix[i], fkPix[i+1], fkPix[i+2], fkPix[i+3] = 90, 200, 160, 60 // U Y V Y
	}
	in := fkNew(fkInputTable)

	m, ok := dlFindMode(in, 1920, 1080, 59.94)
	if !ok || m.Code != 0x48703539 || !m.Progressive || m.Name != "1080p59.94" {
		t.Fatalf("mode not found right: %+v %v", m, ok)
	}
	if _, ok := dlFindMode(in, 1920, 1080, 29.97); ok {
		t.Fatal("1080i taken as 1080p29.97")
	}

	var got int32
	var bad atomic.Value
	var formats []dlMode
	var fmu sync.Mutex
	d, err := dlStart(in, 0, "Pretend DeckLink", m, true,
		func(w, h, rb int, pf, fl uint32, data []byte) {
			if w != 1920 || h != 1080 || rb != 3840 || len(data) != 3840*1080 || data[1] != 200 || data[3] != 60 {
				bad.Store("wrong picture")
			}
			f := newFrame(w, h)
			uyvyToI420(f, data, rb)
			if f.Y()[0] != 200 || f.Y()[1] != 60 || f.U()[0] != 90 || f.V()[0] != 160 {
				bad.Store("wrong conversion")
			}
			atomic.AddInt32(&got, 1)
		},
		func(m dlMode, rgb bool) bool { fmu.Lock(); formats = append(formats, m); fmu.Unlock(); return true })
	if err != nil {
		t.Fatal(err)
	}
	fkFrames.Wait()
	if b := bad.Load(); b != nil {
		t.Fatal(b)
	}
	if got != 10 {
		t.Fatalf("%d pictures arrived, want 10", got)
	}
	if len(formats) != 1 || formats[0].Fps != 50 || !formats[0].Progressive {
		t.Fatalf("signal change: %+v", formats)
	}
	fkMu.Lock()
	en := append([]uint32{}, fkEnabled...)
	fkMu.Unlock()
	if len(en) != 2 || en[0] != 0x48703539 || en[1] != 0x48703530 || fkPauses != 1 || fkFlushes != 1 {
		t.Fatalf("switching to 1080p50: enabled %x, paused %d, flushed %d", en, fkPauses, fkFlushes)
	}
	dlCBMu.Lock()
	keep := dlCBKeep[d.cb]
	dlCBMu.Unlock()
	d.closeNow()
	if fkStops != 1 || fkCB != 0 {
		t.Fatalf("close: stopped %d, callback %x", fkStops, fkCB)
	}
	// after closing, a late picture is ignored (no crash, nothing counted)
	vcall(d.cb, 4, fkNew(fkFrameTable), 0)
	if got != 10 {
		t.Fatal("a picture after closing was taken")
	}
	runtime.KeepAlive(keep)
}

// the build machine has no Blackmagic driver: the list says so instead of failing badly
func TestDeckLinkListWithoutDriver(t *testing.T) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		list, err := dlList()
		t.Logf("DeckLink devices: %d, %v", len(list), err)
	}()
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("listing the Blackmagic devices hangs")
	}
}
