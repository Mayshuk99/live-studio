package main

import (
	"math"
	"testing"
)

// a strip: white text-ish block on transparent, 40 × 8
func testStrip(sw, sh int) []byte {
	px := make([]byte, sw*sh*4)
	for y := 2; y < sh-2; y++ {
		for x := 4; x < sw-10; x++ {
			o := (y*sw + x) * 4
			px[o], px[o+1], px[o+2], px[o+3] = 255, 255, 255, 255
		}
	}
	return px
}

func lumaRow(f *Frame, y int) []byte { return append([]byte(nil), f.Y()[y*f.W:(y+1)*f.W]...) }

func TestTickerMovesAndClips(t *testing.T) {
	sw, sh := 40, 8
	L0, L1 := buildScroll(testStrip(sw, sh), sw, sh, false)
	s := &Scroll{L0: L0, L1: L1, sw: sw, y: 10, cx0: 20, cx1: 100, speed: 60, loops: 0}
	f := newFrame(128, 32)
	fillBlack(f)
	s.pos = 30 // first copy at x = 70
	s.draw(f, 256)
	row := lumaRow(f, 13)
	for x := 0; x < 128; x++ {
		lit := row[x] > 100
		want := x >= 74 && x < 100 // its text starts 4 px in; nothing past the right edge of the window
		if lit != want {
			t.Fatalf("pos 30: x=%d lit=%v want %v", x, lit, want)
		}
	}
	// an odd position: the same picture one pixel further left
	f2 := newFrame(128, 32)
	fillBlack(f2)
	s.pos = 31
	s.draw(f2, 256)
	r2 := lumaRow(f2, 13)
	for x := 0; x < 127; x++ {
		if (r2[x] > 100) != (row[x+1] > 100) {
			t.Fatalf("pos 31 is not pos 30 moved by one pixel at x=%d", x)
		}
	}
	// nothing left of cx0, even when the copies run past it
	f3 := newFrame(128, 32)
	fillBlack(f3)
	s.pos = 150
	s.draw(f3, 256)
	r3 := lumaRow(f3, 13)
	for x := 0; x < 20; x++ {
		if r3[x] > 100 {
			t.Fatalf("drawn left of the window at x=%d", x)
		}
	}
}

func TestTickerRounds(t *testing.T) {
	sw, sh := 40, 8
	L0, L1 := buildScroll(testStrip(sw, sh), sw, sh, false)
	s := &Scroll{L0: L0, L1: L1, sw: sw, cx0: 0, cx1: 100, speed: 1000, loops: 2}
	frames := 0
	for !s.step(16.0) {
		frames++
		if frames > 1000 {
			t.Fatal("never finished")
		}
	}
	// 100 (the window) + 2 rounds of 40 = 180 px at 16 px a frame: done on the 12th step
	if frames != 11 || !s.done {
		t.Fatalf("finished after %d frames", frames+1)
	}
	if s.step(16) {
		t.Fatal("finished twice")
	}
	// for ever: the position wraps, never done
	s2 := &Scroll{sw: sw, cx0: 0, cx1: 100, speed: 1000}
	for i := 0; i < 500; i++ {
		if s2.step(16) {
			t.Fatal("an endless ticker finished")
		}
	}
	if s2.pos > 140 {
		t.Fatalf("position grows: %v", s2.pos)
	}
}

func TestTickerCommands(t *testing.T) {
	e := &Engine{W: 128, H: 32, overlays: map[string]*Overlay{}}
	sw, sh := 40, 8
	e.setTicker(Msg{"id": "tk", "sw": float64(sw), "sh": float64(sh), "y": 10.0, "cx0": 20.0, "cx1": 100.0, "speed": 60.0, "loops": 0.0, "visible": true, "restart": true}, testStrip(sw, sh))
	o := e.overlays["tk"]
	if o == nil || o.scroll == nil || o.target != 1 || o.scroll.cx1 != 100 {
		t.Fatalf("ticker not set: %+v", o)
	}
	o.scroll.pos = 50
	e.tickerSet(Msg{"id": "tk", "speed": 120.0, "y": 13.0})
	if o.scroll.speed != 120 || o.scroll.y != 12 || o.scroll.pos != 50 {
		t.Fatalf("ticker-set: %+v", o.scroll)
	}
	// new text keeps its place unless told to start again
	e.setTicker(Msg{"id": "tk", "sw": float64(sw), "sh": float64(sh)}, testStrip(sw, sh))
	if e.overlays["tk"].scroll.pos != 50 || e.overlays["tk"].scroll.speed != 120 {
		t.Fatal("new text lost the place")
	}
	e.tickerSet(Msg{"id": "tk", "restart": true})
	if e.overlays["tk"].scroll.pos != 0 {
		t.Fatal("restart")
	}
	// odd sizes are refused (layers are placed on even pixels)
	e.setTicker(Msg{"id": "odd", "sw": 41.0, "sh": 8.0}, make([]byte, 41*8*4))
	if e.overlays["odd"] != nil {
		t.Fatal("odd strip accepted")
	}
}

// every speed of the window's table moves the text by exactly the same amount each frame (or alternating evenly by
// half pixels) at 59.94 — no frame that jumps further than the others
func TestScrollEvenSteps(t *testing.T) {
	dt := 1000 * 1001.0 / 60000
	for _, sp := range []float64{30, 60, 90, 120, 150, 180, 240, 300, 360, 420, 130, 77} {
		s := &Scroll{speed: sp, cx0: 0, cx1: 1920, sw: 100000}
		prev, steps := 0, map[int]int{}
		for i := 0; i < 600; i++ {
			s.step(dt)
			x := int(math.Floor(s.pos))
			steps[x-prev]++
			prev = x
		}
		if len(steps) > 2 {
			t.Fatalf("speed %v: uneven steps %v", sp, steps)
		}
		if len(steps) == 2 { // halves: the two sizes take turns
			var a, b int
			for _, n := range steps {
				if a == 0 {
					a = n
				} else {
					b = n
				}
			}
			if a-b > 1 || b-a > 1 {
				t.Fatalf("speed %v: steps do not take turns %v", sp, steps)
			}
		}
	}
}
