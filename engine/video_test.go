package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func testClip(t *testing.T, secs string) string {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("no FFmpeg here")
	}
	p := filepath.Join(t.TempDir(), "clip.mp4")
	out, err := exec.Command("ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=s=320x180:r=30:d="+secs,
		"-pix_fmt", "yuv420p", "-c:v", "libx264", p).CombinedOutput()
	if err != nil {
		t.Skipf("could not make a test clip: %v %s", err, out)
	}
	return p
}

func waitFrame(v *Video, d time.Duration) bool {
	end := time.Now().Add(d)
	for time.Now().Before(end) {
		v.mu.Lock()
		ch := v.next
		v.mu.Unlock()
		if len(ch) > 0 {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}
	return false
}

// a graphics-card decoder that can't start: the next way is tried, the video still plays, and not on the processor for good
func TestVideoDecoderFallsBack(t *testing.T) {
	p := testClip(t, "2")
	if os.Getenv("LS_HAS_CUDA") != "" {
		t.Skip("this PC has a working cuda decoder")
	}
	e := newEngine(Msg{"w": float64(320), "h": float64(180)})
	hwMu.Lock()
	delete(hwDead, "cuda")
	hwMu.Unlock()
	v := newVideo(e, "v", p, "clip", false, "cuda")
	defer v.stop()
	if !waitFrame(v, 10*time.Second) {
		t.Fatal("no picture")
	}
	v.mu.Lock()
	soft, left := v.soft, v.hw
	v.mu.Unlock()
	hwMu.Lock()
	dead := hwDead["cuda"]
	hwMu.Unlock()
	if !dead || soft || (len(left) > 0 && left[0] == "cuda") {
		t.Fatalf("cuda dead %v, soft %v, still to try %v", dead, soft, left)
	}
	// later videos don't try it again
	if o := hwOrder("cuda"); len(o) > 0 && o[0] == "cuda" {
		t.Fatalf("order %v", o)
	}
}

// moved to the very end (no picture there, but no error either): the end of the video, not a broken decoder
func TestVideoSeekToEndIsNotAFailure(t *testing.T) {
	p := testClip(t, "1")
	e := newEngine(Msg{"w": float64(320), "h": float64(180)})
	v := newVideo(e, "v", p, "clip", false, "")
	defer v.stop()
	if !waitFrame(v, 10*time.Second) {
		t.Fatal("no picture")
	}
	v.restart(5) // past the end
	end := time.Now().Add(8 * time.Second)
	for time.Now().Before(end) {
		v.mu.Lock()
		ended, soft := v.ended, v.soft
		v.mu.Unlock()
		if soft {
			t.Fatal("switched to the processor")
		}
		if ended {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("never ended")
}
