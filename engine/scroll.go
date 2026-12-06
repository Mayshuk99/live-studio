package main

import "math"

/* The ticker (бегущая строка, Dec 2026): a strip of text moving right to left inside part of the frame, over and over.
   The window draws the strip once; the engine moves it every output frame, so it runs evenly whatever the window
   is doing. One pixel at a time: the strip is kept twice, at an even and at an odd pixel (the colour planes are
   half size, so a layer can only be placed on even pixels). */

type Scroll struct {
	L0, L1   *Layer // the strip as it is, and moved one pixel to the right
	sw       int    // one round: the text and the gap after it
	y        int
	cx0, cx1 int     // the part of the frame it shows in (even)
	speed    float64 // pixels a second
	loops    int     // how many rounds, 0 = until it is taken off
	pos      float64 // how far it has moved
	done     bool
}

func buildScroll(px []byte, sw, sh int, premult bool) (*Layer, *Layer) {
	L0 := buildLayer(px, sw, sh, false, premult, Key{}, 0, 0, sw, sh, sw, sh)
	w1 := sw + 2
	p1 := make([]byte, w1*sh*4)
	for r := 0; r < sh; r++ {
		copy(p1[(r*w1+1)*4:(r*w1+1+sw)*4], px[r*sw*4:(r+1)*sw*4])
	}
	L1 := buildLayer(p1, w1, sh, false, premult, Key{}, 0, 0, w1, sh, w1, sh)
	return L0, L1
}

/*
how far it moves in one output frame: a whole number of pixels, or a half (Dec 2026). Any other amount makes the

	steps uneven — 2.17 px a frame is 2, 2, 2, 2, 2, 3 … and every sixth frame the text jumps — so the speed is rounded
	to the nearest half pixel a frame: whole ones move exactly the same every frame, halves alternate evenly.
*/
func scrollStep(speed, dt float64) float64 {
	return math.Max(0.5, math.Round(speed*dt/1000*2)/2)
}

// moves it on by one output frame; true when its last round has just gone by
func (s *Scroll) step(dt float64) bool {
	if s.done {
		return false
	}
	s.pos += scrollStep(s.speed, dt)
	cw := float64(s.cx1 - s.cx0)
	if s.loops <= 0 {
		for s.sw > 0 && s.pos > cw+float64(s.sw) {
			s.pos -= float64(s.sw) // a whole round gone by: the same picture
		}
		return false
	}
	if s.pos >= cw+float64(s.loops*s.sw) {
		s.done = true
		return true
	}
	return false
}

func (s *Scroll) draw(f *Frame, g int) {
	if s.sw <= 0 || s.cx1 <= s.cx0 {
		return
	}
	x0 := s.cx1 - int(math.Floor(s.pos))
	for k := 0; s.loops <= 0 || k < s.loops; k++ {
		x := x0 + k*s.sw
		if x >= s.cx1 {
			break
		}
		if x+s.sw <= s.cx0 {
			continue
		}
		if x&1 == 0 {
			blendLayerAt(f, s.L0, g, x, s.y, s.cx0, s.cx1)
		} else {
			blendLayerAt(f, s.L1, g, x-1, s.y, s.cx0, s.cx1)
		}
	}
}

/* a layer drawn at ox, oy (even) instead of its own place, and only between columns cx0 and cx1 (even) */
func blendLayerAt(f *Frame, L *Layer, g, ox, oy, cx0, cx1 int) {
	if L == nil || L.empty || g <= 0 {
		return
	}
	if g > 256 {
		g = 256
	}
	if cx0 < 0 {
		cx0 = 0
	}
	if cx1 > f.W {
		cx1 = f.W
	}
	var inv [256]int32
	for a := 0; a < 256; a++ {
		inv[a] = int32(256 - (a*g+127)/255)
	}
	G := int32(g)
	blendPlaneClip(f.Y(), f.W, f.H, L.Yp, L.A, L.W, L.H, ox, oy, L.spans, G, &inv, cx0, cx1)
	blendPlaneClip(f.U(), f.W/2, f.H/2, L.Up, L.Ac, L.W/2, L.H/2, ox/2, oy/2, L.cspans, G, &inv, cx0/2, cx1/2)
	blendPlaneClip(f.V(), f.W/2, f.H/2, L.Vp, L.Ac, L.W/2, L.H/2, ox/2, oy/2, L.cspans, G, &inv, cx0/2, cx1/2)
}

func blendPlaneClip(dst []byte, dw, dh int, P, A []byte, lw, lh, ox, oy int, spans [][2]int, G int32, inv *[256]int32, cx0, cx1 int) {
	// only the columns that land between cx0 and cx1 (the strip can be far wider than the frame)
	a0, a1 := cx0-ox, cx1-ox
	if a1 <= 0 || a0 >= lw {
		return
	}
	parallel(lh, func(y0, y1 int) {
		for ly := y0; ly < y1; ly++ {
			fy := oy + ly
			if fy < 0 || fy >= dh {
				continue
			}
			s := spans[ly]
			l0, l1 := s[0], s[1]
			if l0 < a0 {
				l0 = a0
			}
			if l1 > a1 {
				l1 = a1
			}
			for lx := l0; lx < l1; lx++ {
				li := ly*lw + lx
				a := A[li]
				if a == 0 {
					continue
				}
				di := fy*dw + ox + lx
				dst[di] = uint8((int32(P[li])*G + int32(dst[di])*inv[a] + 128) >> 8)
			}
		}
	})
}

/* "ticker": the strip (RGBA sw × sh) and where it runs; "ticker-set": move it, change its speed or rounds, start again */
func (e *Engine) setTicker(m Msg, payload []byte) {
	id := m.str("id")
	sw, sh := int(m.num("sw")), int(m.num("sh"))
	if sw <= 0 || sh <= 0 || sw%2 != 0 || sh%2 != 0 || len(payload) < sw*sh*4 {
		return
	}
	L0, L1 := buildScroll(payload[:sw*sh*4], sw, sh, m.boolean("premult")) // (before taking the lock: it can take a few ms)
	e.mu.Lock()
	defer e.mu.Unlock()
	o := e.overlays[id]
	n := &Overlay{id: id, opacity: 1, fadeMs: 400, z: 900}
	sc := &Scroll{}
	if o != nil && o.scroll != nil {
		cp := *o
		n = &cp
		*sc = *o.scroll
	}
	sc.L0, sc.L1, sc.sw = L0, L1, sw
	n.scroll = sc
	n.layer = nil
	n.sw, n.sh = sw, sh
	if m.has("z") {
		n.z = m.num("z")
	}
	applyScroll(sc, m)
	applyOverlayOpts(n, m)
	e.overlays[id] = n
	e.orderOK = false
}

func (e *Engine) tickerSet(m Msg) {
	e.mu.Lock()
	defer e.mu.Unlock()
	o := e.overlays[m.str("id")]
	if o == nil || o.scroll == nil {
		return
	}
	applyScroll(o.scroll, m)
	applyOverlayOpts(o, m)
}

func applyScroll(s *Scroll, m Msg) {
	if m.has("y") {
		s.y = int(m.num("y")) &^ 1
	}
	if m.has("cx0") {
		s.cx0, s.cx1 = int(m.num("cx0"))&^1, int(m.num("cx1"))&^1
	}
	if m.has("speed") {
		s.speed = m.num("speed")
	}
	if m.has("loops") {
		s.loops = int(m.num("loops"))
	}
	if m.boolean("restart") {
		s.pos, s.done = 0, false
	}
}
