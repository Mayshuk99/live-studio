package main

import "testing"

// a picture that glides: it starts lower, comes up into its place, and is drawn whole there
func TestGlide(t *testing.T) {
	px := make([]byte, 8*8*4)
	for i := range px {
		px[i] = 255
	}
	L := buildLayer(px, 8, 8, true, true, Key{}, 0, 16, 8, 8, 64, 64)
	top := func(dy int) int {
		f := newFrame(64, 64)
		blendLayerDown(f, L, 256, dy)
		for y := 0; y < 64; y++ {
			if f.Y()[y*64+4] > 200 {
				return y
			}
		}
		return -1
	}
	for _, c := range [][2]int{{0, 16}, {5, 21}, {-7, 9}, {-20, 0}, {60, -1}} {
		if g := top(c[0]); g != c[1] {
			t.Errorf("moved %d: top row %d, want %d", c[0], g, c[1])
		}
	}
	o := &Overlay{moveA: 60, moveB: 0, moveMs: 500}
	last := 61
	for i := 0; i < 20; i++ {
		y := o.glide(1000.0 / 30)
		if y > last || last-y > 9 {
			t.Errorf("step %d: %d after %d", i, y, last)
		}
		last = y
	}
	if last != 0 {
		t.Errorf("ends at %d", last)
	}
}
