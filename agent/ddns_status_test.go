package main

import "testing"

func TestParseDdnsGoConfigUnconfigured(t *testing.T) {
	st := parseDdnsGoConfig("ipv4:\n  enable: true\n  domains:\n  - \"\"\nipv6:\n  enable: false\n  domains:\n  - \"\"\ndns:\n  name: alidns\n  id: \"\"\n  secret: \"\"\nnotallowwanaccess: true\n")
	if !st.IPv4Enabled || st.IPv6Enabled || len(st.Domains) != 0 || st.CredentialsOK || st.Configured || st.Provider != "alidns" || !st.NotAllowWAN {
		t.Fatalf("unexpected %+v", st)
	}
}

func TestParseDdnsGoConfigConfigured(t *testing.T) {
	st := parseDdnsGoConfig("ipv4:\n  enable: false\nipv6:\n  enable: true\n  domains:\n  - home.example.com\ndns:\n  name: cloudflare\n  id: x\n  secret: y\n")
	if !st.Configured || len(st.Domains) != 1 || st.Domains[0] != "home.example.com" {
		t.Fatalf("unexpected %+v", st)
	}
}
