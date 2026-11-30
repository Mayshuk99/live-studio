package main

import "encoding/binary"

/*
UYVY (8-bit 4:2:2, what a Blackmagic card gives: U0 Y0 V0 Y1 …) into the engine's YUV 4:2:0 frame: the brightness
as it is, the colour of two lines averaged into one. Eight bytes at a time (4 pixels), split over a few threads —
a 1080p picture takes well under a millisecond. rowBytes: the card's line length in bytes (may be more than w*2).
*/
func uyvyToI420(dst *Frame, src []byte, rowBytes int) {
	W, H := dst.W, dst.H
	if rowBytes < W*2 || len(src) < rowBytes*(H-1)+W*2 {
		return
	}
	Y, U, V := dst.Y(), dst.U(), dst.V()
	cw := W / 2
	parallel(H/2, func(r0, r1 int) {
		for r := r0; r < r1; r++ {
			a := src[2*r*rowBytes : 2*r*rowBytes+W*2]
			b := src[(2*r+1)*rowBytes : (2*r+1)*rowBytes+W*2]
			ya := Y[2*r*W : 2*r*W+W]
			yb := Y[(2*r+1)*W : (2*r+1)*W+W]
			u := U[r*cw : r*cw+cw]
			v := V[r*cw : r*cw+cw]
			x := 0
			for ; x+4 <= W; x += 4 {
				pa := binary.LittleEndian.Uint64(a[x*2:])
				pb := binary.LittleEndian.Uint64(b[x*2:])
				binary.LittleEndian.PutUint32(ya[x:], packY(pa))
				binary.LittleEndian.PutUint32(yb[x:], packY(pb))
				// the colour bytes as four 16-bit lanes (U0 V0 U1 V1), the two lines averaged (rounded)
				c := ((pa & 0x00FF00FF00FF00FF) + (pb & 0x00FF00FF00FF00FF) + 0x0001000100010001) >> 1
				u[x/2], v[x/2] = byte(c), byte(c>>16)
				u[x/2+1], v[x/2+1] = byte(c>>32), byte(c>>48)
			}
			for ; x+2 <= W; x += 2 { // (a width that is not a multiple of 4)
				i := x * 2
				ya[x], ya[x+1], yb[x], yb[x+1] = a[i+1], a[i+3], b[i+1], b[i+3]
				u[x/2] = byte((int(a[i]) + int(b[i]) + 1) >> 1)
				v[x/2] = byte((int(a[i+2]) + int(b[i+2]) + 1) >> 1)
			}
		}
	})
	if H%2 == 1 { // an odd last line: its own brightness, the colour above kept
		a := src[(H-1)*rowBytes:]
		for x := 0; x < W; x++ {
			Y[(H-1)*W+x] = a[x*2+1]
		}
	}
}

// the four brightness bytes (1, 3, 5, 7) of eight UYVY bytes, in order
func packY(p uint64) uint32 {
	y := (p >> 8) & 0x00FF00FF00FF00FF  // Y0 . Y1 . Y2 . Y3 .
	y = (y | y>>8) & 0x0000FFFF0000FFFF // Y0 Y1 . . Y2 Y3 . .
	return uint32(y | y>>16)
}
