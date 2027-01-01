package main

import (
	"encoding/binary"
	"math"
	"os/exec"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type Base struct {
	Key, Src   string
	Zoom, X, Y float64
	Green      *Green // green screen: this picture keyed over Green.Bg
	Pip        *Pip   // picture-in-picture on top
	Place      *Place // the picture itself made smaller and placed anywhere (nil: it fills the frame)
	Under      *Place // the holding slide over a video: Under.Bg in its box, this picture (see-through) on top
}

// where the main picture goes when it does not fill the frame, and what shows around it
type Place struct {
	RX, RY, RW, RH float64
	Border         bool
	Bg             *Base // nil: black
}

// the small picture: its own source and framing, a box anywhere on the picture (parts of the whole, 0…1)
type Pip struct {
	Base
	RX, RY, RW, RH float64
	Border         bool
}

type acqInfo struct {
	cnt uint64
	at  time.Time
	ok  bool
}

type Trans struct {
	to    *Base
	start time.Time
	dur   float64 // ms
}

type smoothState struct {
	zoom, x, y float64
	tick       uint64
}

type Still struct {
	layer    *Layer // the picture with its see-through parts (only when the window asks for it: the holding slide over a video)
	f        *Frame
	cache    *Frame
	cacheFor Rect
	cached   bool
}

type Overlay struct {
	id              string
	z               float64
	src             []byte
	sw, sh          int
	bgra, premult   bool
	key             Key
	x, y, w, h      int
	layer           *Layer
	alpha, target   float64
	fadeMs, opacity float64
	wait            float64 // ms before it starts to come in (the next verse waits until the one before is nearly gone)
	moveA, moveB    float64 // it glides from moveA to moveB (frame pixels down) in moveMs; moveT = ms gone by
	moveMs, moveT   float64
	scroll          *Scroll // a ticker: moved every frame (see scroll.go)
}

type Engine struct {
	W, H           int
	fpsNum, fpsDen int
	period         time.Duration
	ffmpeg         string
	moveSpeed      float64

	mu     sync.Mutex
	cams   map[string]*Camera
	videos map[string]*Video
	stills map[string]*Still
	colors map[string]*colorLUT
	cur    *Base
	trans  *Trans
	sm     map[string]*smoothState
	black  struct {
		from, to float64
		start    time.Time
		dur      float64
	}
	overlays map[string]*Overlay
	order    []*Overlay
	orderOK  bool
	audio    *Audio
	outputs  map[string]*Output
	groupGo  map[string]bool // outputs started together (recording + ISO): all get their first frame on the same tick
	pool     chan *Frame
	scB      *Frame
	vidTick  map[string]uint64

	pvPgmW, pvPgmH, pvPgmEvery int
	pvCamW, pvCamH, pvCamEvery int
	pvCamYUV                   bool              // the window takes YUV 4:2:0 pictures (sharper for the same data)
	pvVids                     bool              // the window also takes the pictures of the videos on air (instead of drawing its own)
	vidSent                    map[string]int    // the picture of each video the window has
	vidSentAt                  map[string]uint64 // and when it was sent
	pvCams                     []string
	kA, kS                     []byte // green screen: alpha and colour kept, per colour sample
	pipFrame                   *Frame // the small picture, drawn at its own size
	mainFrame                  *Frame // the main picture when it is placed smaller

	clockCam  string
	lastCount uint64
	tickAt    time.Time          // the time this output frame stands for
	acq       map[string]acqInfo // cameras drawn this frame: which frame, when it arrived
	stopped   atomic.Bool

	// stats for the last second
	st struct {
		ticks, late, resync, pgmRepeat, pgmSkip int
		maxLate, renderSum, renderMax           time.Duration
		phaseErr                                time.Duration
	}
}

func newEngine(m Msg) *Engine {
	e := &Engine{
		W: int(m.num("w")), H: int(m.num("h")), fpsNum: int(m.num("fpsNum")), fpsDen: int(m.num("fpsDen")),
		ffmpeg: m.str("ffmpeg"), moveSpeed: 0.12,
		cams: map[string]*Camera{}, videos: map[string]*Video{}, stills: map[string]*Still{}, colors: map[string]*colorLUT{},
		sm: map[string]*smoothState{}, overlays: map[string]*Overlay{}, outputs: map[string]*Output{}, groupGo: map[string]bool{},
		audio: newAudio(), pool: make(chan *Frame, 64), vidTick: map[string]uint64{}, acq: map[string]acqInfo{},
	}
	if e.W <= 0 || e.H <= 0 {
		e.W, e.H = 1920, 1080
	}
	e.W &^= 1
	e.H &^= 1
	if e.fpsNum <= 0 || e.fpsDen <= 0 {
		e.fpsNum, e.fpsDen = 60000, 1001
	}
	if e.ffmpeg == "" {
		e.ffmpeg = "ffmpeg"
	}
	if m.has("moveSpeed") {
		e.moveSpeed = m.num("moveSpeed")
	}
	e.period = time.Duration(float64(time.Second) * float64(e.fpsDen) / float64(e.fpsNum))
	e.scB = newFrame(e.W, e.H)
	e.black.dur = 1
	return e
}

func ease(t float64) float64 {
	if t < 0.5 {
		return 2 * t * t
	}
	return 1 - math.Pow(-2*t+2, 2)/2
}

func (e *Engine) getFrame() *OutFrame {
	var f *Frame
	select {
	case f = <-e.pool:
	default:
		f = newFrame(e.W, e.H)
	}
	return &OutFrame{f: f, refs: 1, pool: e.pool}
}

/* ---------- commands from Live Studio ---------- */

func baseOf(m Msg) *Base {
	if m == nil || m.str("src") == "" {
		return nil
	}
	b := &Base{Key: m.str("key"), Src: m.str("src"), Zoom: 1, X: 0.5, Y: 0.5}
	if m.has("zoom") {
		b.Zoom = m.num("zoom")
	}
	if m.has("x") {
		b.X = m.num("x")
	}
	if m.has("y") {
		b.Y = m.num("y")
	}
	if b.Key == "" {
		b.Key = b.Src
	}
	b.Green = greenOf(m.obj("green"), b.Key)
	if pm := m.obj("pip"); pm != nil {
		if pb := baseOf(pm); pb != nil {
			pb.Green, pb.Pip = nil, nil
			if pb.Key == pb.Src {
				pb.Key = b.Key + ":p"
			}
			p := &Pip{Base: *pb, RX: 0.67, RY: 0.05, RW: 0.3, RH: 0.3, Border: pm.boolean("border")}
			if r, ok := pm["rect"].([]any); ok && len(r) == 4 {
				f := func(i int) float64 { v, _ := r[i].(float64); return v }
				p.RX, p.RY, p.RW, p.RH = f(0), f(1), f(2), f(3)
			}
			b.Pip = p
		}
	}
	if pm := m.obj("place"); pm != nil {
		if r, ok := pm["rect"].([]any); ok && len(r) == 4 {
			f := func(i int) float64 { v, _ := r[i].(float64); return v }
			pl := &Place{RX: f(0), RY: f(1), RW: f(2), RH: f(3), Border: pm.boolean("border")}
			if bm := pm.obj("bg"); bm != nil {
				if bb := baseOf(bm); bb != nil {
					bb.Green, bb.Pip, bb.Place = nil, nil, nil
					if bb.Key == bb.Src {
						bb.Key = b.Key + ":bg"
					}
					pl.Bg = bb
				}
			}
			if pl.RW > 0 && pl.RH > 0 {
				b.Place = pl
			}
		}
	}
	if um := m.obj("under"); um != nil {
		if ub := baseOf(um); ub != nil {
			ub.Green, ub.Pip, ub.Place, ub.Under = nil, nil, nil, nil
			if ub.Key == ub.Src {
				ub.Key = b.Key + ":u"
			}
			u := &Place{RW: 1, RH: 1, Bg: ub}
			if r, ok := um["rect"].([]any); ok && len(r) == 4 {
				f := func(i int) float64 { v, _ := r[i].(float64); return v }
				if f(2) > 0 && f(3) > 0 {
					u.RX, u.RY, u.RW, u.RH = f(0), f(1), f(2), f(3)
				}
			}
			b.Under = u
		}
	}
	return b
}

func keyOf(m Msg) Key {
	k := Key{}
	if m == nil {
		return k
	}
	k.On = m.boolean("on")
	k.R, k.G, k.B = m.num("r"), m.num("g"), m.num("b")
	k.Tol = 0.15
	if m.has("tol") {
		k.Tol = m.num("tol")
	}
	return k
}

func (e *Engine) command(cmd string, m Msg, payload []byte) {
	switch cmd {
	case "camera":
		id := m.str("id")
		c := newCamera(e, id, m.strs("args"), m.num("fps"), int(m.num("w")), int(m.num("h")), m.str("exe"), m.boolean("free"), parseDLWant(m))
		e.mu.Lock()
		old := e.cams[id]
		e.cams[id] = c
		e.mu.Unlock()
		if old != nil {
			old.stop()
		}
	case "decklink-list": // the Blackmagic cards Blackmagic's own interface sees (for "Blackmagic direct" in Inputs)
		go func() {
			list, err := dlList()
			if err != nil {
				send(Msg{"ev": "decklink", "error": err.Error()}, nil)
				return
			}
			send(Msg{"ev": "decklink", "cards": list}, nil)
		}()
	case "camera-close", "source-remove":
		id := m.str("id")
		e.mu.Lock()
		c, v := e.cams[id], e.videos[id]
		delete(e.cams, id)
		delete(e.videos, id)
		delete(e.stills, id)
		delete(e.vidSent, id)
		delete(e.vidSentAt, id)
		e.mu.Unlock()
		if c != nil {
			c.stop()
		}
		if v != nil {
			v.stop()
		}
	case "color":
		id := m.str("id")
		c := Color{Exposure: m.num("exposure"), Contrast: 1, Saturation: 1, Gamma: 1, Temp: m.num("temp"), Tint: m.num("tint"), Black: m.num("black")}
		if m.has("contrast") {
			c.Contrast = m.num("contrast")
		}
		if m.has("saturation") {
			c.Saturation = m.num("saturation")
		}
		if m.has("gamma") {
			c.Gamma = m.num("gamma")
		}
		var lut *colorLUT
		if !c.neutral() {
			lut = makeColorLUT(c)
		}
		e.mu.Lock()
		if lut == nil {
			delete(e.colors, id)
		} else {
			e.colors[id] = lut
		}
		e.mu.Unlock()
	case "still":
		w, h := int(m.num("w")), int(m.num("h"))
		if w < 2 || h < 2 || len(payload) < w*h*4 {
			return
		}
		f := rgbaToFrame(payload, w, h)
		var layer *Layer
		if m.boolean("alpha") {
			layer = buildLayer(payload, w, h, false, false, Key{}, 0, 0, e.W, e.H, e.W, e.H)
		}
		e.mu.Lock()
		e.stills[m.str("id")] = &Still{f: f, layer: layer}
		e.mu.Unlock()
	case "video":
		id := m.str("id")
		v := newVideo(e, id, m.str("path"), m.str("name"), m.boolean("loop"), m.str("hw"))
		e.mu.Lock()
		old := e.videos[id]
		e.videos[id] = v
		e.mu.Unlock()
		if old != nil {
			old.stop()
		}
	case "video-state":
		e.mu.Lock()
		v := e.videos[m.str("id")]
		e.mu.Unlock()
		if v != nil {
			if m.has("loop") {
				v.setLoop(m.boolean("loop"), m.boolean("free"), m.num("dur"), m.num("t"))
			}
			v.setState(m.boolean("playing"), m.num("t"))
		}
	case "program":
		b := baseOf(m.obj("base"))
		ms := m.num("ms")
		e.mu.Lock()
		if ms <= 0 {
			e.trans = nil
			e.cur = b
		} else {
			if e.trans != nil {
				e.cur = e.trans.to
			}
			e.trans = &Trans{to: b, start: time.Now(), dur: ms}
		}
		e.mu.Unlock()
	case "black":
		e.mu.Lock()
		v := e.blackNow(time.Now())
		to := 0.0
		if m.boolean("on") {
			to = 1
		}
		ms := m.num("ms")
		if ms < 1 {
			ms = 1
		}
		e.black.from, e.black.to, e.black.start, e.black.dur = v, to, time.Now(), ms
		e.mu.Unlock()
	case "move-speed":
		e.mu.Lock()
		e.moveSpeed = m.num("v")
		e.mu.Unlock()
	case "overlay":
		e.setOverlay(m, payload)
	case "overlay-patch":
		e.patchOverlay(m, payload)
	case "overlay-set":
		e.overlaySet(m)
	case "ticker":
		e.setTicker(m, payload)
	case "ticker-set":
		e.tickerSet(m)
	case "overlay-remove":
		e.mu.Lock()
		delete(e.overlays, m.str("id"))
		e.orderOK = false
		e.mu.Unlock()
	case "audio":
		if len(payload) >= 4 {
			n := len(payload) / 4
			s := make([]float32, n)
			for i := 0; i < n; i++ {
				s[i] = math.Float32frombits(binary.LittleEndian.Uint32(payload[i*4:]))
			}
			ch := int(m.num("ch"))
			if ch < 1 {
				ch = 2
			}
			e.audio.push(s, ch, m.num("rate"))
		}
	case "output-start":
		prio := -1 // (older Live Studio: below normal)
		if m.has("prio") {
			prio = int(m.num("prio"))
		}
		// enc + encArgs: encode inside the engine when that works here (FFmpeg then only adds the sound and sends / saves)
		var enc *encCfg
		if m.has("enc") && len(m.strs("encArgs")) > 0 && m.str("src") == "" {
			enc = encCfgOf(m.obj("enc"), e)
		}
		e.startOutput(m.str("id"), m.strs("args"), m.str("src"), m.str("group"), int(m.num("groupSize")), prio, enc, m.strs("encArgs"), int(m.num("soundSkipMs")), int(m.num("ach")))
	case "enc-probe":
		// would the encoder inside the engine work here? (asked when it is switched on in Settings; the answer goes to the log
		// and the window — the same test runs by itself before an output uses it)
		c := encCfg{Kind: "nvenc", W: e.W, H: e.H, FpsNum: e.fpsNum, FpsDen: e.fpsDen}
		go func() {
			p := probeEncoder(c, e.ffmpeg)
			send(Msg{"ev": "enc-probe", "ok": p.OK, "card": p.Card, "error": p.Error, "stage": p.Stage, "noCard": p.NoCard, "api": p.API, "match": p.Match}, nil)
		}()
	case "output-stop":
		e.stopOutput(m.str("id"), false)
	case "output-kill":
		e.stopOutput(m.str("id"), true)
	case "preview":
		e.mu.Lock()
		if p := m.obj("pgm"); p != nil {
			e.pvPgmW, e.pvPgmH, e.pvPgmEvery = int(p.num("w")), int(p.num("h")), int(p.num("every"))
		}
		if p := m.obj("cam"); p != nil {
			e.pvCamW, e.pvCamH, e.pvCamEvery = int(p.num("w")), int(p.num("h")), int(p.num("every"))
			e.pvCamYUV = p.str("fmt") == "yuv"
		}
		if m.has("cams") {
			e.pvCams = m.strs("cams")
		}
		if m.has("vids") {
			e.pvVids = m.boolean("vids")
		}
		e.mu.Unlock()
	}
}

func (e *Engine) setOverlay(m Msg, payload []byte) {
	id := m.str("id")
	sw, sh := int(m.num("sw")), int(m.num("sh"))
	if sw <= 0 || sh <= 0 || len(payload) < sw*sh*4 {
		return
	}
	e.mu.Lock()
	o := e.overlays[id]
	e.mu.Unlock()
	n := &Overlay{id: id, opacity: 1, fadeMs: 400}
	if o != nil {
		cp := *o
		n = &cp
	}
	n.src = payload[:sw*sh*4]
	n.sw, n.sh = sw, sh
	n.bgra, n.premult = m.boolean("bgra"), m.boolean("premult")
	if m.has("key") {
		n.key = keyOf(m.obj("key"))
	}
	n.x, n.y, n.w, n.h = int(m.num("x")), int(m.num("y")), int(m.num("w")), int(m.num("h"))
	if n.w <= 0 || n.h <= 0 {
		n.w, n.h = sw, sh
	}
	if m.has("z") {
		n.z = m.num("z")
	}
	applyOverlayOpts(n, m)
	n.layer = buildLayer(n.src, n.sw, n.sh, n.bgra, n.premult, n.key, n.x, n.y, n.w, n.h, e.W, e.H)
	e.mu.Lock()
	if cur := e.overlays[id]; cur != nil && o != nil && cur != o {
		// changed meanwhile (fades): keep its current fade state
		n.alpha, n.target, n.wait = cur.alpha, cur.target, cur.wait
	} else if o != nil && !m.has("alpha") {
		n.alpha = o.alpha
	}
	e.overlays[id] = n
	e.orderOK = false
	e.mu.Unlock()
}

// how far down it is drawn now (the next verse glides up into its place, the one before glides on upwards)
func (o *Overlay) glide(dt float64) int {
	if o.moveMs <= 0 {
		return 0
	}
	o.moveT = math.Min(o.moveMs, o.moveT+dt)
	return int(math.Round(o.moveA + (o.moveB-o.moveA)*ease(o.moveT/o.moveMs)))
}

func applyOverlayOpts(n *Overlay, m Msg) {
	if m.has("opacity") {
		n.opacity = m.num("opacity")
	}
	if m.has("fadeMs") {
		n.fadeMs = m.num("fadeMs")
	}
	if m.has("moveMs") {
		n.moveA, n.moveB, n.moveMs, n.moveT = m.num("moveFrom"), m.num("moveTo"), m.num("moveMs"), 0
	}
	if m.has("visible") {
		if m.boolean("visible") {
			if n.target != 1 {
				n.wait = m.num("waitMs")
			}
			n.target = 1
		} else {
			n.target = 0
		}
	}
	if m.has("alpha") {
		n.alpha = m.num("alpha")
		n.target = n.alpha
	}
}

// a changed part of a web page
func (e *Engine) patchOverlay(m Msg, payload []byte) {
	id := m.str("id")
	px, py, pw, ph := int(m.num("px")), int(m.num("py")), int(m.num("pw")), int(m.num("ph"))
	e.mu.Lock()
	o := e.overlays[id]
	e.mu.Unlock()
	if o == nil || o.scroll != nil || pw <= 0 || ph <= 0 || len(payload) < pw*ph*4 || px < 0 || py < 0 || px+pw > o.sw || py+ph > o.sh {
		return
	}
	cp := *o
	cp.src = append([]byte(nil), o.src...)
	for r := 0; r < ph; r++ {
		copy(cp.src[((py+r)*o.sw+px)*4:((py+r)*o.sw+px+pw)*4], payload[r*pw*4:(r+1)*pw*4])
	}
	cp.layer = buildLayer(cp.src, cp.sw, cp.sh, cp.bgra, cp.premult, cp.key, cp.x, cp.y, cp.w, cp.h, e.W, e.H)
	e.mu.Lock()
	if cur := e.overlays[id]; cur != nil {
		cp.moveA, cp.moveB, cp.moveMs, cp.moveT = cur.moveA, cur.moveB, cur.moveMs, cur.moveT
		cp.alpha, cp.target, cp.opacity, cp.fadeMs, cp.z, cp.wait = cur.alpha, cur.target, cur.opacity, cur.fadeMs, cur.z, cur.wait
		e.overlays[id] = &cp
		e.orderOK = false
	}
	e.mu.Unlock()
}

func (e *Engine) overlaySet(m Msg) {
	id := m.str("id")
	e.mu.Lock()
	o := e.overlays[id]
	if o == nil || o.scroll != nil { // (a ticker: ticker-set)
		e.mu.Unlock()
		return
	}
	cp := *o
	e.mu.Unlock()
	applyOverlayOpts(&cp, m)
	rebuild := false
	if m.has("z") {
		cp.z = m.num("z")
	}
	if m.has("w") {
		x, y, w, h := int(m.num("x")), int(m.num("y")), int(m.num("w")), int(m.num("h"))
		if x != cp.x || y != cp.y || w != cp.w || h != cp.h {
			cp.x, cp.y, cp.w, cp.h = x, y, w, h
			rebuild = true
		}
	}
	if m.has("key") {
		if k := keyOf(m.obj("key")); k != cp.key {
			cp.key = k
			rebuild = true
		}
	}
	if rebuild {
		cp.layer = buildLayer(cp.src, cp.sw, cp.sh, cp.bgra, cp.premult, cp.key, cp.x, cp.y, cp.w, cp.h, e.W, e.H)
	}
	e.mu.Lock()
	if cur := e.overlays[id]; cur != nil {
		if !m.has("alpha") {
			cp.alpha = cur.alpha
		}
		e.overlays[id] = &cp
		e.orderOK = false
	}
	e.mu.Unlock()
}

func (e *Engine) blackNow(now time.Time) float64 {
	p := float64(now.Sub(e.black.start).Milliseconds()) / e.black.dur
	if p > 1 {
		p = 1
	}
	if p < 0 {
		p = 0
	}
	return e.black.from + (e.black.to-e.black.from)*p
}

/* ---------- drawing one output frame ---------- */

func (e *Engine) smoothFor(b *Base, n uint64) *smoothState {
	s := e.sm[b.Key]
	if s == nil || s.tick+1 < n {
		s = &smoothState{zoom: b.Zoom, x: b.X, y: b.Y, tick: n}
		e.sm[b.Key] = s
		return s
	}
	if s.tick != n {
		k := math.Max(0, math.Min(1, e.moveSpeed*(60*float64(e.fpsDen)/float64(e.fpsNum))))
		s.zoom += (b.Zoom - s.zoom) * k
		s.x += (b.X - s.x) * k
		s.y += (b.Y - s.y) * k
		if math.Abs(b.Zoom-s.zoom) < 1e-4 {
			s.zoom = b.Zoom
		}
		if math.Abs(b.X-s.x) < 1e-5 {
			s.x = b.X
		}
		if math.Abs(b.Y-s.y) < 1e-5 {
			s.y = b.Y
		}
		s.tick = n
	}
	return s
}

func (e *Engine) renderBase(dst *Frame, b *Base, n uint64) {
	if b != nil && b.Under != nil { // the holding slide over a video
		if s := e.stills[b.Src]; s != nil && s.layer != nil { // (the slide without see-through parts, a moment after the video was chosen: as it is)
			u := b.Under
			if u.RX == 0 && u.RY == 0 && u.RW >= 1 && u.RH >= 1 {
				e.renderPlain(dst, u.Bg, n, true)
			} else {
				fillBlack(dst)
				e.drawBox(dst, u.Bg, u.RX, u.RY, u.RW, u.RH, false, n, &e.mainFrame)
			}
			blendLayer(dst, s.layer, 256)
			return
		}
	}
	if b != nil && b.Green != nil {
		e.renderPlain(dst, b.Green.Bg, n, true) // the background (black when there is none)
		fg := e.scratch()
		if e.renderPlain(fg, b, n, false) {
			e.keyOver(dst, fg, b.Green, e.colors[b.Src])
		}
		e.unscratch(fg)
		e.drawPip(dst, b.Pip, n)
		return
	}
	if b != nil && b.Place != nil { // the picture smaller, somewhere on its background
		e.renderPlain(dst, b.Place.Bg, n, true)
		pl := b.Place
		e.drawBox(dst, b, pl.RX, pl.RY, pl.RW, pl.RH, pl.Border, n, &e.mainFrame)
		e.drawPip(dst, b.Pip, n)
		return
	}
	e.renderPlain(dst, b, n, true)
	if b != nil {
		e.drawPip(dst, b.Pip, n)
	}
}

// the small picture: drawn at its own size into a scratch picture, then copied into place (with a white border)
func (e *Engine) drawPip(dst *Frame, p *Pip, n uint64) {
	if p == nil {
		return
	}
	e.drawBox(dst, &p.Base, p.RX, p.RY, p.RW, p.RH, p.Border, n, &e.pipFrame)
}

// one picture at its own size into a scratch picture (kept in *cache), then copied into place (with a white border)
func (e *Engine) drawBox(dst *Frame, b *Base, rx, ry, rw, rh float64, border bool, n uint64, cache **Frame) {
	W, H := dst.W, dst.H
	pw := int(rw*float64(W)+0.5) &^ 1
	ph := int(rh*float64(H)+0.5) &^ 1
	if pw < 16 || ph < 16 {
		return
	}
	if pw > W {
		pw = W
	}
	if ph > H {
		ph = H
	}
	px := int(rx*float64(W)+0.5) &^ 1
	py := int(ry*float64(H)+0.5) &^ 1
	px = max(0, min(px, W-pw))
	py = max(0, min(py, H-ph))
	sub := *cache
	if sub == nil || sub.W != pw || sub.H != ph {
		sub = newFrame(pw, ph)
		*cache = sub
	}
	if !e.renderPlain(sub, b, n, true) {
		fillColor(sub, 18, 20, 26) // (not ready yet: dark, like the window shows it)
	}
	if border {
		fillRect(dst, px-4, py-4, pw+8, ph+8, 235, 128, 128)
	}
	blit(dst, sub, px, py)
}

// a solid box (Y, U, V), clipped to the picture; even positions so the colour planes line up
func fillRect(f *Frame, x, y, w, h int, Y, U, V uint8) {
	x0, y0 := max(0, x)&^1, max(0, y)&^1
	x1, y1 := min(f.W, x+w), min(f.H, y+h)
	if x1 <= x0 || y1 <= y0 {
		return
	}
	fy := f.Y()
	for r := y0; r < y1; r++ {
		row := fy[r*f.W+x0 : r*f.W+x1]
		for i := range row {
			row[i] = Y
		}
	}
	cw := f.W / 2
	fu, fv := f.U(), f.V()
	for r := y0 / 2; r < (y1+1)/2; r++ {
		for c := x0 / 2; c < (x1+1)/2 && c < cw; c++ {
			fu[r*cw+c], fv[r*cw+c] = U, V
		}
	}
}

// copies src into dst with its top-left corner at (x, y) (even)
func blit(dst, src *Frame, x, y int) {
	dy, sy := dst.Y(), src.Y()
	for r := 0; r < src.H; r++ {
		copy(dy[(y+r)*dst.W+x:(y+r)*dst.W+x+src.W], sy[r*src.W:(r+1)*src.W])
	}
	dcw, scw := dst.W/2, src.W/2
	du, dv, su, sv := dst.U(), dst.V(), src.U(), src.V()
	for r := 0; r < src.H/2; r++ {
		o := (y/2+r)*dcw + x/2
		copy(du[o:o+scw], su[r*scw:(r+1)*scw])
		copy(dv[o:o+scw], sv[r*scw:(r+1)*scw])
	}
}

// one picture filling the frame; false when there was nothing to draw (dst is then black)
func (e *Engine) renderPlain(dst *Frame, b *Base, n uint64, color bool) bool {
	if b == nil {
		fillBlack(dst)
		return false
	}
	if strings.HasPrefix(b.Src, "#") && len(b.Src) == 7 { // a plain colour
		var c [3]uint8
		for i := 0; i < 3; i++ {
			v := hexVal(b.Src[1+i*2])<<4 | hexVal(b.Src[2+i*2])
			c[i] = uint8(v)
		}
		fillColor(dst, c[0], c[1], c[2])
		return true
	}
	sm := e.smoothFor(b, n)
	if c := e.cams[b.Src]; c != nil {
		f, cnt, at := c.acquireAt(e.tickAt)
		e.acq[b.Src] = acqInfo{cnt, at, f != nil}
		if f == nil {
			c.release()
			fillBlack(dst)
			return false
		}
		drawFramed(dst, f, framing(f.W, f.H, dst.W, dst.H, sm.zoom, sm.x, sm.y))
		c.release()
	} else if v := e.videos[b.Src]; v != nil {
		var f *Frame
		if e.vidTick[b.Src] == n+1 { // already advanced this frame (the same video on both sides of a fade)
			v.mu.Lock()
			f = v.cur
			v.mu.Unlock()
		} else {
			f = v.frame()
			e.vidTick[b.Src] = n + 1
		}
		if f == nil {
			fillBlack(dst)
			return false
		}
		drawFramed(dst, f, framing(f.W, f.H, dst.W, dst.H, sm.zoom, sm.x, sm.y))
	} else if s := e.stills[b.Src]; s != nil {
		r := framing(s.f.W, s.f.H, dst.W, dst.H, sm.zoom, sm.x, sm.y)
		if !s.cached || s.cacheFor != r || s.cache.W != dst.W || s.cache.H != dst.H {
			if s.cache == nil || s.cache.W != dst.W || s.cache.H != dst.H {
				s.cache = newFrame(dst.W, dst.H)
			}
			drawFramed(s.cache, s.f, r)
			s.cacheFor, s.cached = r, true
		}
		copy(dst.Buf, s.cache.Buf)
	} else {
		fillBlack(dst)
		return false
	}
	if lut := e.colors[b.Src]; color && lut != nil {
		applyColor(dst, lut)
	}
	return true
}

func hexVal(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	}
	return 0
}

func (e *Engine) samplesFor(n uint64) int {
	num, den := uint64(e.fpsNum), uint64(e.fpsDen)
	return int((n+1)*48000*den/num - n*48000*den/num)
}

// one output frame; returns how much to move the clock to stay half a frame after the camera on air
func (e *Engine) tick(n uint64, now time.Time) time.Duration {
	t0 := time.Now()
	of := e.getFrame()
	e.mu.Lock()
	e.tickAt = now
	for k := range e.acq {
		delete(e.acq, k)
	}
	dt := e.period.Seconds() * 1000
	// program picture
	if e.trans != nil {
		p := float64(now.Sub(e.trans.start).Microseconds()) / 1000 / e.trans.dur
		if p >= 1 {
			e.cur = e.trans.to
			e.trans = nil
			e.renderBase(of.f, e.cur, n)
		} else {
			// (the old picture straight into the output, the new one beside it, mixed in place: one picture less to copy)
			e.renderBase(of.f, e.cur, n)
			e.renderBase(e.scB, e.trans.to, n)
			lerpFrames(of.f, of.f, e.scB, int(ease(math.Max(0, p))*256+0.5))
		}
	} else {
		e.renderBase(of.f, e.cur, n)
	}
	// graphics and captions, lowest first
	if !e.orderOK {
		e.order = e.order[:0]
		for _, o := range e.overlays {
			e.order = append(e.order, o)
		}
		sort.Slice(e.order, func(i, j int) bool {
			if e.order[i].z != e.order[j].z {
				return e.order[i].z < e.order[j].z
			}
			return e.order[i].id < e.order[j].id
		})
		e.orderOK = true
	}
	for _, o := range e.order {
		if o.alpha < o.target && o.wait > 0 {
			o.wait -= dt
		} else if o.alpha < o.target {
			if o.fadeMs <= 0 {
				o.alpha = o.target
			} else {
				o.alpha = math.Min(o.target, o.alpha+dt/o.fadeMs)
			}
		} else if o.alpha > o.target {
			if o.fadeMs <= 0 {
				o.alpha = o.target
			} else {
				o.alpha = math.Max(o.target, o.alpha-dt/o.fadeMs)
			}
		}
		if o.scroll != nil {
			if o.alpha > 0 {
				if o.scroll.step(dt) {
					o.target = 0 // its last round has gone by: it fades out, and the window is told
					go send(Msg{"ev": "ticker-done", "id": o.id}, nil)
				}
				o.scroll.draw(of.f, int(ease(o.alpha)*o.opacity*256+0.5))
			}
			continue
		}
		if o.alpha > 0 {
			blendLayerDown(of.f, o.layer, int(ease(o.alpha)*o.opacity*256+0.5), o.glide(dt))
		}
	}
	if b := e.blackNow(now); b > 0.001 {
		fadeToBlack(of.f, int(b*256+0.5))
	}
	// the camera on air sets the pace: one new camera frame per output frame
	var corr time.Duration
	clock := ""
	if e.trans != nil && e.trans.to != nil {
		clock = e.trans.to.Src
	} else if e.cur != nil {
		clock = e.cur.Src
	}
	if c := e.cams[clock]; c != nil {
		// the frame actually shown, and its ideal time
		a, drawn := e.acq[clock]
		if !drawn {
			c.mu.Lock()
			a = acqInfo{c.count, c.ideal, len(c.ring) > 0}
			c.mu.Unlock()
		}
		cnt, at, ok := a.cnt, a.at, a.ok
		c.mu.Lock()
		ok = ok && c.ok
		c.mu.Unlock()
		// (a network source has its own frame rate: a picture shown twice there is normal, not a hitch)
		if clock == e.clockCam && ok && !c.free {
			switch d := cnt - e.lastCount; {
			case d == 0:
				e.st.pgmRepeat++
			case d > 1:
				e.st.pgmSkip += int(d - 1)
			}
		}
		e.clockCam, e.lastCount = clock, cnt
		// keep the moment we pick from (now − cushion) half way between two ideal frame times
		if ok && c.lock && !at.IsZero() && now.Sub(at) < camLatency+3*e.period {
			ph := now.Add(-camLatency).Sub(at) % e.period
			if ph < 0 {
				ph += e.period
			}
			errv := ph - e.period/2
			e.st.phaseErr = errv
			corr = -errv / 50
			lim := 150 * time.Microsecond
			if corr > lim {
				corr = lim
			} else if corr < -lim {
				corr = -lim
			}
		}
	} else {
		e.clockCam = ""
	}
	pcm, pcmCh := e.audio.pull(e.samplesFor(n))
	// ISO recordings: one camera each, full picture (with its colour correction), on the same tick as the program
	for _, o := range e.outputs {
		if o.src != "" && !o.closing && o.live.Load() {
			f := e.getFrame()
			e.renderPlain(f.f, &Base{Key: "iso:" + o.src, Src: o.src, Zoom: 1, X: 0.5, Y: 0.5}, n, true)
			o.iso = f
		}
	}
	e.dispatch(of, pcm, pcmCh)
	pgmW, pgmH, pgmEvery := e.pvPgmW, e.pvPgmH, e.pvPgmEvery
	camW, camH, camEvery, camYUV := e.pvCamW, e.pvCamH, e.pvCamEvery, e.pvCamYUV
	var pvCams []*Camera
	var pvIDs []string
	if camEvery > 0 && camW > 0 && camH > 0 {
		// the cameras take turns (one on this frame, the next on the next), so the work is spread out
		for i, id := range e.pvCams {
			if (n+uint64(i))%uint64(camEvery) != uint64(camEvery/2) {
				continue
			}
			if c := e.cams[id]; c != nil {
				pvCams = append(pvCams, c)
				pvIDs = append(pvIDs, id)
			}
		}
	}
	// the videos on air: each new picture once (a 29.97 video in a 59.94 program: 30 a second), so the window's monitors
	// show the engine's pictures and the window does not have to put its own copy of the video on the graphics card
	type pvVid struct {
		id string
		f  *Frame
	}
	var pvV []pvVid
	if e.pvVids && camW > 0 && camH > 0 && camYUV {
		if e.vidSent == nil {
			e.vidSent, e.vidSentAt = map[string]int{}, map[string]uint64{}
		}
		for id, v := range e.videos {
			if e.vidTick[id] != n+1 { // not drawn this frame (not on air)
				continue
			}
			v.mu.Lock()
			f, cn := v.cur, v.curN
			v.mu.Unlock()
			// (a paused one again every quarter of a second: the window goes on showing the engine's picture while it is on air)
			if f != nil && (e.vidSent[id] != cn || n-e.vidSentAt[id] >= 15) {
				e.vidSent[id], e.vidSentAt[id] = cn, n
				pvV = append(pvV, pvVid{id, f}) // (v.cur stays as it is until the next frame: only this loop changes it)
			}
		}
	}
	e.mu.Unlock()
	rt := time.Since(t0)
	e.st.renderSum += rt
	if rt > e.st.renderMax {
		e.st.renderMax = rt
	}
	// small pictures for the window (sent only if the window keeps up)
	if pgmEvery > 0 && pgmW > 0 && n%uint64(pgmEvery) == 0 && picRoom() {
		buf := make([]byte, pgmW*pgmH*4)
		toRGBA(of.f, pgmW, pgmH, buf)
		sendPic(packet(Msg{"ev": "pgm-frame", "w": pgmW, "h": pgmH}, buf))
	}
	for _, pv := range pvV {
		if !picRoom() {
			break
		}
		pw, ph := camW&^1, camH&^1
		f := pv.f
		sendPic(packetFill(Msg{"ev": "vid-frame", "id": pv.id, "w": pw, "h": ph, "fmt": "yuv"}, pw*ph*3/2, func(b []byte) { toYUVSmall(f, pw, ph, b) }))
	}
	for i, c := range pvCams {
		if !picRoom() {
			break
		}
		f, _, _ := c.acquire()
		if f != nil && camYUV {
			pw, ph := camW&^1, camH&^1
			p := packetFill(Msg{"ev": "cam-frame", "id": pvIDs[i], "w": pw, "h": ph, "fmt": "yuv"}, pw*ph*3/2, func(b []byte) { toYUVSmall(f, pw, ph, b) })
			c.release()
			sendPic(p)
		} else if f != nil {
			buf := make([]byte, camW*camH*4)
			toRGBA(f, camW, camH, buf)
			c.release()
			sendPic(packet(Msg{"ev": "cam-frame", "id": pvIDs[i], "w": camW, "h": camH}, buf))
		} else {
			c.release()
		}
	}
	of.release()
	return corr
}

/* ---------- the clock ---------- */

func (e *Engine) run() {
	T := e.period
	next := time.Now().Add(T)
	secAt := time.Now()
	var n uint64
	for !e.stopped.Load() {
		if d := time.Until(next); d > 0 {
			time.Sleep(d)
		}
		now := time.Now()
		late := now.Sub(next)
		if late > 300*time.Millisecond { // the PC stalled: start counting again from now
			e.st.resync++
			next = now
		}
		if late > T/2 {
			e.st.late++
		}
		if late > e.st.maxLate {
			e.st.maxLate = late
		}
		corr := e.tick(n, now)
		e.st.ticks++
		n++
		next = next.Add(T + corr)
		if now.Sub(secAt) >= time.Second {
			secAt = now
			e.sendStats()
		}
	}
}

func (e *Engine) sendStats() {
	cams := Msg{}
	vids := Msg{}
	outs := Msg{}
	e.mu.Lock()
	for id, c := range e.cams {
		c.secondTick()
		c.mu.Lock()
		cams[id] = Msg{"fps": c.fps, "ok": c.ok, "jitMs": float64(c.jit.Microseconds()) / 1000, "late": c.tooLate, "comb": math.Round(c.comb*10) / 10, "dark": c.dark, "pid": pidOf(c.cmd), "direct": c.dl != nil}
		c.mu.Unlock()
	}
	for id, v := range e.videos {
		v.mu.Lock()
		vids[id] = Msg{"playing": v.playing, "pos": math.Round(v.pos*100) / 100, "repeats": v.repeats, "ended": v.ended, "pid": pidOf(v.cmd)}
		v.repeats = 0
		v.mu.Unlock()
	}
	for id, o := range e.outputs {
		outs[id] = Msg{"dropped": o.dropped, "enc": o.encName, "encMs": math.Round(float64(o.encNs.Swap(0))/float64(max64(1, o.encN.Swap(0)))/1e4) / 100}
	}
	st := e.st
	e.st.ticks, e.st.late, e.st.resync, e.st.pgmRepeat, e.st.pgmSkip = 0, 0, 0, 0, 0
	e.st.maxLate, e.st.renderSum, e.st.renderMax = 0, 0, 0
	clock := e.clockCam
	e.mu.Unlock()
	ams, under, over, ppm := e.audio.stats()
	avg := 0.0
	if st.ticks > 0 {
		avg = float64(st.renderSum.Microseconds()) / float64(st.ticks) / 1000
	}
	send(Msg{"ev": "stats", "ticks": st.ticks, "late": st.late, "resync": st.resync, "maxLateMs": float64(st.maxLate.Microseconds()) / 1000,
		"repeat": st.pgmRepeat, "skip": st.pgmSkip, "clock": clock, "phaseMs": float64(st.phaseErr.Microseconds()) / 1000,
		"renderMs": math.Round(avg*100) / 100, "renderMaxMs": float64(st.renderMax.Microseconds()) / 1000,
		"cams": cams, "videos": vids, "outputs": outs, "audioMs": math.Round(ams), "audioUnder": under, "audioOver": over, "audioPpm": math.Round(ppm)}, nil)
}

func (e *Engine) shutdown() {
	e.stopped.Store(true)
	e.mu.Lock()
	ids := []string{}
	for id := range e.outputs {
		ids = append(ids, id)
	}
	e.mu.Unlock()
	for _, id := range ids {
		e.stopOutput(id, false)
	}
	// give the encoders time to finish their files
	for i := 0; i < 100; i++ {
		e.mu.Lock()
		left := len(e.outputs)
		e.mu.Unlock()
		if left == 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	e.mu.Lock()
	for _, c := range e.cams {
		c.stop()
	}
	for _, v := range e.videos {
		v.stop()
	}
	e.mu.Unlock()
	time.Sleep(200 * time.Millisecond)
}

// a child process's id (for the log's processor shares), 0 if it isn't running
func pidOf(cmd *exec.Cmd) int {
	if cmd == nil || cmd.Process == nil {
		return 0
	}
	return cmd.Process.Pid
}
