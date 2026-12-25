package main

import "testing"

func TestWidthFromHtMode(t *testing.T) {
	for mode, want := range map[string]int{"HE80": 80, "VHT40": 40, "HT20": 20, "": 0} {
		if got := widthFromHtMode(mode); got != want {
			t.Fatalf("%s: got %d want %d", mode, got, want)
		}
	}
}
