package main

import (
	"math/rand"
	"testing"
	"time"
)

// the fast way gives exactly what the plain per-pixel way gives (also with padded lines and odd widths)
func TestUYVYToI420(t *testing.T) {
	for _, sz := range [][3]int{{1920, 1080, 3840}, {1280, 720, 1280*2 + 64}, {6, 4, 12}, {10, 6, 24}} {
		W, H, rb := sz[0], sz[1], sz[2]
		src := make([]byte, rb*H)
		rand.New(rand.NewSource(int64(W))).Read(src)
		got := newFrame(W, H)
		uyvyToI420(got, src, rb)
		want := newFrame(W, H)
		Y, U, V := want.Y(), want.U(), want.V()
		for y := 0; y < H; y++ {
			for x := 0; x < W; x++ {
				Y[y*W+x] = src[y*rb+x*2+1]
			}
		}
		for r := 0; r < H/2; r++ {
			for c := 0; c < W/2; c++ {
				i, j := 2*r*rb+c*4, (2*r+1)*rb+c*4
				U[r*(W/2)+c] = byte((int(src[i]) + int(src[j]) + 1) >> 1)
				V[r*(W/2)+c] = byte((int(src[i+2]) + int(src[j+2]) + 1) >> 1)
			}
		}
		for i := range got.Buf {
			if got.Buf[i] != want.Buf[i] {
				t.Fatalf("%dx%d (line %d bytes): byte %d is %d, should be %d", W, H, rb, i, got.Buf[i], want.Buf[i])
			}
		}
	}
}

func TestUYVYToI420Speed(t *testing.T) {
	src := make([]byte, 3840*1080)
	f := newFrame(1920, 1080)
	start := time.Now()
	for i := 0; i < 60; i++ {
		uyvyToI420(f, src, 3840)
	}
	t.Logf("1080p UYVY → 4:2:0: %.2f ms a picture", float64(time.Since(start).Microseconds())/60/1000)
}
