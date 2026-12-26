package main

import (
	"context"
	"homelab-agent/internal/sysx"
	"strings"

	"time"
)

func cmdOutputTimeout(d time.Duration, name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	return sysx.Command(ctx, name, args...).Output()
}

func cmdCombinedTimeout(d time.Duration, name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	return sysx.Command(ctx, name, args...).CombinedOutput()
}

func cmdRunTimeout(d time.Duration, name string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	return sysx.Command(ctx, name, args...).Run()
}

// uciValue reads one UCI option, returning "" when uci or the option is
// absent. The value is never logged by callers (it may be a secret).
func uciValue(key string) string {
	out, err := cmdOutputTimeout(2*time.Second, "uci", "-q", "get", key)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}
