//go:build !windows

package main

import "errors"

// Blackmagic's own interface (DeckLink) is used on Windows only; elsewhere cameras go through FFmpeg
func dlOpen(want dlWant, w, h int, fps float64, onFrame func(w, h, rowBytes int, pixFmt, flags uint32, data []byte), onFormat func(m dlMode, rgb bool) bool) (dlCap, bool, error) {
	return nil, true, errors.New("Blackmagic direct capture is only on Windows")
}

type dlCard struct {
	Idx     int    `json:"idx"`
	Name    string `json:"name"`
	Model   string `json:"model"`
	PID     int64  `json:"pid,string"`
	Detect  bool   `json:"detect"`
	Capture bool   `json:"capture"`
}

func dlList() ([]*dlCard, error) {
	return nil, errors.New("Blackmagic direct capture is only on Windows")
}
