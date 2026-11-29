package main

import (
	"math/rand"
	"testing"
)

// the quicker pixel loops give exactly the pixels of the plain ones they replaced

func scalePlaneRef(dst []byte, dw, dh int, src []byte, sw, sh int, r Rect) {
	for y := 0; y < dh; y++ {
		fy := (r.Y+(float64(y)+0.5)/float64(dh)*r.H)*float64(sh) - 0.5
		if fy < 0 {
			fy = 0
		}
		j := int(fy)
		if j >= sh-1 {
			j = sh - 2
			fy = float64(sh - 1)
		}
		wy := int32((fy - float64(j)) * 256)
		for x := 0; x < dw; x++ {
			fx := (r.X+(float64(x)+0.5)/float64(dw)*r.W)*float64(sw) - 0.5
			if fx < 0 {
				fx = 0
			}
			i := int(fx)
			if i >= sw-1 {
				i = sw - 2
				fx = float64(sw - 1)
			}
			wx := int32((fx - float64(i)) * 256)
			a := int32(src[j*sw+i])*(256-wx) + int32(src[j*sw+i+1])*wx
			b := int32(src[(j+1)*sw+i])*(256-wx) + int32(src[(j+1)*sw+i+1])*wx
			dst[y*dw+x] = uint8((a*(256-wy) + b*wy + 32768) >> 16)
		}
	}
}

func randFrame(w, h int, rng *rand.Rand) *Frame {
	f := newFrame(w, h)
	rng.Read(f.Buf)
	return f
}

func TestFastScaleMatches(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	src := randFrame(320, 180, rng)
	for k, r := range []Rect{{0, 0, 1, 1}, framing(320, 180, 640, 360, 1.3, 0.3, 0.7), framing(320, 180, 200, 112, 2, 0.9, 0.1), {0.1, 0.05, 0.5, 0.6}} {
		for _, d := range [][2]int{{640, 360}, {200, 112}, {320, 180}, {1000, 562}} {
			a, b := make([]byte, d[0]*d[1]), make([]byte, d[0]*d[1])
			scalePlane(a, d[0], d[1], src.Y(), 320, 180, r)
			scalePlaneRef(b, d[0], d[1], src.Y(), 320, 180, r)
			for i := range a {
				if a[i] != b[i] {
					t.Fatalf("rect %d size %v: pixel %d is %d, not %d", k, d, i, a[i], b[i])
				}
			}
		}
	}
}

func TestFastLerpAndBlackMatch(t *testing.T) {
	rng := rand.New(rand.NewSource(2))
	for _, sz := range [][2]int{{1920, 1080}, {66, 34}} {
		a, b, d := randFrame(sz[0], sz[1], rng), randFrame(sz[0], sz[1], rng), newFrame(sz[0], sz[1])
		for _, tt := range []int{0, 1, 77, 128, 255, 256} {
			lerpFrames(d, a, b, tt)
			for i := range d.Buf {
				want := uint8((int32(a.Buf[i])*int32(256-tt) + int32(b.Buf[i])*int32(tt) + 128) >> 8)
				if d.Buf[i] != want {
					t.Fatalf("lerp %v t %d: byte %d is %d, not %d", sz, tt, i, d.Buf[i], want)
				}
			}
			f := newFrame(sz[0], sz[1])
			copy(f.Buf, a.Buf)
			fadeToBlack(f, tt)
			ny := sz[0] * sz[1]
			for i := range f.Buf {
				k := int32(16 * tt)
				if i >= ny {
					k = int32(128 * tt)
				}
				want := uint8((int32(a.Buf[i])*int32(256-tt) + k + 128) >> 8)
				if f.Buf[i] != want {
					t.Fatalf("black %v t %d: byte %d is %d, not %d", sz, tt, i, f.Buf[i], want)
				}
			}
		}
	}
}

func TestFastColorMatches(t *testing.T) {
	rng := rand.New(rand.NewSource(3))
	a := randFrame(640, 360, rng)
	b := newFrame(640, 360)
	copy(b.Buf, a.Buf)
	L := makeColorLUT(Color{Exposure: 0.3, Contrast: 1.2, Saturation: 1.4, Temp: 0.5, Tint: -0.2, Gamma: 1})
	applyColor(a, L)
	y := b.Y()
	for i, v := range y {
		y[i] = L.y[v]
	}
	u, v := b.U(), b.V()
	for i := range u {
		u[i] = clamp8(int((int32(u[i])-128)*L.sat>>8 + 128 + L.du))
		v[i] = clamp8(int((int32(v[i])-128)*L.sat>>8 + 128 + L.dv))
	}
	for i := range a.Buf {
		if a.Buf[i] != b.Buf[i] {
			t.Fatalf("byte %d is %d, not %d", i, a.Buf[i], b.Buf[i])
		}
	}
}

func TestFastLayerMatches(t *testing.T) {
	rng := rand.New(rand.NewSource(4))
	w, h := 64, 30
	px := make([]byte, w*h*4)
	rng.Read(px)
	for i := 0; i < w*h; i += 3 {
		px[i*4+3] = []byte{0, 255, 1, 128}[i%4]
	}
	for _, bgra := range []bool{false, true} {
		for _, pre := range []bool{false, true} {
			got := buildLayer(px, w, h, bgra, pre, Key{}, 2, 4, w, h, 128, 72)
			// the decimal way, through the keyed branch with nothing keyed
			want := buildLayerRef(px, w, h, bgra, pre)
			for i := range got.Yp {
				if got.Yp[i] != want.Yp[i] || got.A[i] != want.A[i] {
					t.Fatalf("bgra %v premult %v: pixel %d", bgra, pre, i)
				}
			}
			for i := range got.Up {
				if got.Up[i] != want.Up[i] || got.Vp[i] != want.Vp[i] || got.Ac[i] != want.Ac[i] {
					t.Fatalf("bgra %v premult %v: colour %d", bgra, pre, i)
				}
			}
		}
	}
}

func buildLayerRef(px []byte, w, h int, bgra, premult bool) *Layer {
	pm := make([]byte, len(px))
	for i := 0; i < w*h; i++ {
		o := i * 4
		r, g, b, a := px[o], px[o+1], px[o+2], px[o+3]
		if bgra {
			r, b = b, r
		}
		R, G, B, A := float64(r), float64(g), float64(b), float64(a)
		if !premult {
			R, G, B = R*A/255, G*A/255, B*A/255
		}
		pm[o], pm[o+1], pm[o+2], pm[o+3] = uint8(R+0.5), uint8(G+0.5), uint8(B+0.5), uint8(A+0.5)
	}
	// premultiplied RGBA in, so the rest is the same code
	return buildLayer(pm, w, h, false, true, Key{}, 2, 4, w, h, 128, 72)
}
