package main

import (
	"math"
	"testing"
)

// the holding slide over a video: the background shows through where the slide is see-through
func TestUnder(t *testing.T) {
	const W, H = 320, 180
	e := newEngine(Msg{"w": float64(W), "h": float64(H)})
	pic := func(at func(x int) [4]uint8) []byte {
		p := make([]byte, W*H*4)
		for i := 0; i < W*H; i++ {
			c := at(i % W)
			copy(p[i*4:], c[:])
		}
		return p
	}
	slide := pic(func(x int) [4]uint8 {
		if x < 100 {
			return [4]uint8{200, 30, 30, 255}
		} else if x < 200 {
			return [4]uint8{0, 0, 0, 128}
		}
		return [4]uint8{0, 0, 0, 0}
	})
	e.command("still", Msg{"id": "bg", "w": float64(W), "h": float64(H)}, pic(func(int) [4]uint8 { return [4]uint8{230, 230, 230, 255} }))
	base := func(r ...any) map[string]any {
		return map[string]any{"key": "h", "src": "hold", "under": map[string]any{"src": "bg", "rect": r}}
	}
	f := newFrame(W, H)
	Y := func(x int) int { return int(f.Y()[90*W+x]) }
	near := func(n string, got, want int) {
		if math.Abs(float64(got-want)) > 3 {
			t.Errorf("%s: %d want %d", n, got, want)
		}
	}
	red, _, _ := rgbToYUV(200, 30, 30)
	white, _, _ := rgbToYUV(230, 230, 230)
	e.command("program", Msg{"base": base(0.0, 0.0, 1.0, 1.0), "ms": float64(0)}, nil)
	e.command("still", Msg{"id": "hold", "w": float64(W), "h": float64(H), "alpha": true}, slide)
	e.renderBase(f, e.cur, 1)
	near("solid part", Y(50), int(red))
	near("half see-through", Y(150), (int(white)+16)/2)
	near("see-through", Y(260), int(white))
	// only a part of the slide has the video behind it
	e.command("program", Msg{"base": base(0.8, 0.0, 0.2, 1.0), "ms": float64(0)}, nil)
	e.renderBase(f, e.cur, 2)
	near("beside the video", Y(230), 16)
	near("the video's part", Y(300), int(white))
	// a slide without see-through parts: as before
	e.command("still", Msg{"id": "hold", "w": float64(W), "h": float64(H)}, slide)
	e.renderBase(f, e.cur, 3)
	near("no see-through slide", Y(50), int(red))
}

// a video that goes round is not started again when the window's copy starts its next round
func TestLoopState(t *testing.T) {
	mk := func() *Video {
		return &Video{e: newEngine(Msg{"w": float64(64), "h": float64(36)}), id: "v", loop: true, dur: 16, playing: true, cur: newFrame(64, 36), pos: 32.1}
	}
	v := mk()
	v.setState(true, 0.05)
	if v.gen != 0 {
		t.Error("the next round must not restart it")
	}
	v.setState(true, 5)
	if v.gen == 0 {
		t.Error("a real jump restarts it")
	}
	v = mk()
	v.alone = true
	v.setState(true, 5)
	if v.gen != 0 {
		t.Error("behind the holding slide it just goes round")
	}
	v.setLoop(false, false, 16, 0)
	if v.gen == 0 || v.loop {
		t.Error("the same file as the opening video plays once, from its start")
	}
	v.stop()
}

func BenchmarkUnder(b *testing.B) {
	e := newEngine(Msg{"w": float64(1920), "h": float64(1080)})
	p := make([]byte, 1920*1080*4)
	for i := 3; i < len(p); i += 4 {
		p[i] = 90
	}
	e.command("still", Msg{"id": "bg", "w": float64(1920), "h": float64(1080)}, p)
	e.command("still", Msg{"id": "hold", "w": float64(1920), "h": float64(1080), "alpha": true}, p)
	e.command("program", Msg{"base": map[string]any{"key": "h", "src": "hold", "under": map[string]any{"src": "bg"}}, "ms": float64(0)}, nil)
	f := newFrame(1920, 1080)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		e.renderBase(f, e.cur, uint64(i+1))
	}
}
