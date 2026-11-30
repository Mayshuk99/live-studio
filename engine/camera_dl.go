package main

import (
	"fmt"
	"strconv"
	"time"
)

/*
A camera read straight from a Blackmagic card through Blackmagic's own interface (decklink_windows.go) instead of
FFmpeg and the Windows driver: the card gives UYVY, turned into the engine's 4:2:0 frame right here (uyvy.go), and
from there it is the same camera as any other (the steady timeline in arrived(), the mixer, the monitors).

When this way cannot work — no Blackmagic driver, the card not found or in use, a signal it cannot take as it is
(interlaced, another size, RGB) — the window is told ("cam-direct-fail") and opens the camera the usual way.
*/

// which card: its persistent id (survives a restart and other cards being added), else its place in the list
type dlWant struct {
	Idx  int
	PID  int64
	Name string
	Fps  float64
}

type dlMode struct {
	Code        uint32
	Name        string
	W, H        int
	Fps         float64
	Progressive bool
}

type dlCap interface {
	close()
	name() string
}

func parseDLWant(m Msg) *dlWant {
	if !m.has("dl") {
		return nil
	}
	o := m.obj("dl")
	pid, _ := strconv.ParseInt(o.str("pid"), 10, 64) // (as text: a 64-bit id does not survive a JavaScript number)
	return &dlWant{Idx: int(o.num("idx")), PID: pid, Name: o.str("name")}
}

func (c *Camera) outFps() float64 { return float64(c.e.fpsNum) / float64(c.e.fpsDen) }

func (c *Camera) dlLoop() {
	fps := c.dl.Fps
	if fps <= 1 {
		fps = c.outFps()
	}
	for tries := 1; ; tries++ {
		select {
		case <-c.dlStop:
			return
		default:
		}
		c.setStatus(false, "Connecting…")
		capt, permanent, err := dlOpen(*c.dl, c.W, c.H, fps, c.dlFrame, c.dlFormat)
		if err != nil {
			// in use: the camera's previous reader (FFmpeg) may still be letting go of the card — a few more tries
			if permanent || tries >= 4 {
				c.dlGiveUp(err.Error())
				return
			}
			c.setStatus(false, "No picture — retrying ("+err.Error()+")")
			select {
			case <-c.dlStop:
				return
			case <-time.After(2 * time.Second):
			}
			continue
		}
		logf("camera %s: Blackmagic direct — %s, %d×%d at %g (no FFmpeg)", c.id, capt.name(), c.W, c.H, fps)
		// nothing for 4 s after starting: hand it back to the usual way
		go func() {
			select {
			case <-c.dlStop:
			case <-time.After(4 * time.Second):
				c.mu.Lock()
				n, sig := c.dlGot, c.dlNoSig
				c.mu.Unlock()
				if n == 0 && sig == 0 {
					c.dlGiveUp("no pictures came from the card")
				}
			}
		}()
		<-c.dlStop
		capt.close()
		return
	}
}

// the direct way does not work for this camera: the window opens it the usual way (FFmpeg)
func (c *Camera) dlGiveUp(why string) {
	c.mu.Lock()
	stopped := c.stopped
	c.mu.Unlock()
	if stopped {
		return
	}
	logf("camera %s: Blackmagic direct does not work here — %s", c.id, why)
	c.setStatus(false, "Blackmagic direct: "+why)
	send(Msg{"ev": "cam-direct-fail", "id": c.id, "why": why}, nil)
	c.dlEnd.Do(func() { close(c.dlStop) })
}

// a picture from the card (on the card's own thread)
func (c *Camera) dlFrame(w, h, rowBytes int, pixFmt, flags uint32, data []byte) {
	select {
	case <-c.dlStop:
		return
	default:
	}
	if data == nil { // the card says: nothing at its input
		c.mu.Lock()
		c.dlNoSig++
		c.dlGot = 0
		n := c.dlNoSig
		c.dark = true
		c.mu.Unlock()
		if n == 15 {
			c.setStatus(false, "No signal at the card's input")
		}
		return
	}
	if w != c.W || h != c.H || pixFmt != 0x32767579 {
		logOnce("dl-size-"+c.id, 30*time.Second, "camera %s: Blackmagic direct sent %d×%d — waiting for %d×%d", c.id, w, h, c.W, c.H)
		return
	}
	c.mu.Lock()
	buf := c.bufs[c.filling]
	c.dlNoSig = 0
	got := c.dlGot
	c.dlGot++
	c.mu.Unlock()
	uyvyToI420(buf, data, rowBytes)
	if got%30 == 5 {
		c.look(buf)
	}
	c.arrived(time.Now())
	if got == 1 {
		c.setStatus(true, "Running")
	}
}

// the card noticed another signal: the same size, progressive, YUV → captured at its rate; anything else → the usual way
func (c *Camera) dlFormat(m dlMode, rgb bool) bool {
	switch {
	case rgb:
		go c.dlGiveUp("the card gets an RGB signal (from a computer?) — the usual way converts it")
		return false
	case !m.Progressive:
		go c.dlGiveUp(fmt.Sprintf("the signal is interlaced (%s) — the usual way deinterlaces it", m.Name))
		return false
	case m.W != c.W || m.H != c.H:
		go c.dlGiveUp(fmt.Sprintf("the signal is %s (%d×%d) — the usual way scales it", m.Name, m.W, m.H))
		return false
	}
	if m.Fps > 1 {
		c.mu.Lock()
		c.period = time.Duration(float64(time.Second) / m.Fps)
		c.lock = !c.free && abs(m.Fps-c.outFps()) < 0.01
		c.ideal = time.Time{}
		c.mu.Unlock()
	}
	logf("camera %s: Blackmagic direct — the signal is %s", c.id, m.Name)
	return true
}
