package main

import (
	"bufio"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
)

/* ---------- the picture line: the monitors' pictures straight to Live Studio's window ----------

   The small pictures of the cameras and of the video on air (see engine.go, "small pictures for the window") used to go
   out on stdout with everything else, through Live Studio's main process, and from there to the window: 2 cameras and a
   video at 1280×720 are about 120 MB a second, and the window got only 8–19 screen refreshes a second while the opening
   video played (28 Nov, "Highest"). The window now opens a WebSocket to the engine itself (127.0.0.1, with the same
   secret as the sound line) and takes them there; the main process does not touch them.

   Each picture is one binary WebSocket message holding the usual packet: [u32 header length][u32 payload length]
   [JSON header][payload]. Pictures the window has not taken yet are not queued up: when it is behind, new ones are
   skipped (the monitors show the next one), exactly as on stdout. Without the window connected, stdout as before. */

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

type picClient struct {
	q    chan []byte
	done chan struct{}
	once sync.Once
}

func (c *picClient) close() { c.once.Do(func() { close(c.done) }) }

var (
	picOnce sync.Once
	picPort int
	picCur  atomic.Pointer[picClient]
)

// the port of the picture line (started the first time)
func picLine() int {
	picOnce.Do(func() {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return
		}
		picPort = ln.Addr().(*net.TCPAddr).Port
		go http.Serve(ln, http.HandlerFunc(servePics))
	})
	return picPort
}

func servePics(w http.ResponseWriter, r *http.Request) {
	key, _ := soundKey.Load().(string)
	if key == "" || subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("key")), []byte(key)) != 1 {
		http.Error(w, "no", http.StatusForbidden)
		return
	}
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") || r.Header.Get("Sec-WebSocket-Key") == "" {
		http.Error(w, "websocket only", http.StatusBadRequest)
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		return
	}
	conn, rw, err := hj.Hijack()
	if err != nil {
		return
	}
	sum := sha1.Sum([]byte(r.Header.Get("Sec-WebSocket-Key") + wsGUID))
	rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
		base64.StdEncoding.EncodeToString(sum[:]) + "\r\n\r\n")
	if rw.Flush() != nil {
		conn.Close()
		return
	}
	if tc, ok := conn.(*net.TCPConn); ok {
		tc.SetNoDelay(true)
		tc.SetWriteBuffer(8 << 20)
	}
	c := &picClient{q: make(chan []byte, 6), done: make(chan struct{})}
	if old := picCur.Swap(c); old != nil { // (a window that opened it again: the newest one)
		old.close()
	}
	go func() { // what the window sends: only a close (or the line going away)
		defer c.close()
		readClientFrames(rw.Reader)
	}()
	defer func() {
		c.close()
		picCur.CompareAndSwap(c, nil)
		conn.Close()
	}()
	bw := bufio.NewWriterSize(conn, 1<<20)
	for {
		select {
		case <-c.done:
			return
		case p := <-c.q:
			if writeBinaryFrame(bw, p) != nil {
				return
			}
			if len(c.q) == 0 && bw.Flush() != nil {
				return
			}
		}
	}
}

// one unmasked binary message from the server
func writeBinaryFrame(w io.Writer, p []byte) error {
	var h [10]byte
	h[0] = 0x82
	n := 2
	switch l := len(p); {
	case l < 126:
		h[1] = byte(l)
	case l < 1<<16:
		h[1] = 126
		binary.BigEndian.PutUint16(h[2:], uint16(l))
		n = 4
	default:
		h[1] = 127
		binary.BigEndian.PutUint64(h[2:], uint64(l))
		n = 10
	}
	if _, err := w.Write(h[:n]); err != nil {
		return err
	}
	_, err := w.Write(p)
	return err
}

// reads (and throws away) what the window sends, until it closes
func readClientFrames(r *bufio.Reader) {
	for {
		var h [2]byte
		if _, err := io.ReadFull(r, h[:]); err != nil {
			return
		}
		op, l := h[0]&0x0f, int64(h[1]&0x7f)
		switch l {
		case 126:
			var b [2]byte
			if _, err := io.ReadFull(r, b[:]); err != nil {
				return
			}
			l = int64(binary.BigEndian.Uint16(b[:]))
		case 127:
			var b [8]byte
			if _, err := io.ReadFull(r, b[:]); err != nil {
				return
			}
			l = int64(binary.BigEndian.Uint64(b[:]))
		}
		if h[1]&0x80 != 0 {
			l += 4 // the mask
		}
		if op == 0x8 || l > 1<<20 {
			return
		}
		if _, err := io.CopyN(io.Discard, r, l); err != nil {
			return
		}
	}
}

// room for another monitor picture (on the picture line when the window has it, else on stdout)
func picRoom() bool {
	if c := picCur.Load(); c != nil {
		return len(c.q) < cap(c.q)
	}
	return sendRoom()
}

// a monitor picture: skipped when there is no room
func sendPic(p []byte) {
	if c := picCur.Load(); c != nil {
		select {
		case c.q <- p:
		default:
		}
		return
	}
	sendLossyPacket(p)
}
