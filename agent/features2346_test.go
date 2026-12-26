package main

import "testing"

func TestHistoryOnlineRoamOffline(t *testing.T) {
	st := &deviceHistoryState{Devices: map[string]*deviceHistoryEntry{}}
	applyHistorySnapshot(st, []ruijieTerminal{{Name: "phone", MAC: "AA:BB:CC:DD:EE:FF", IP: "192.168.110.9", APHost: "192.168.110.14", APLabel: "E2633"}}, 1000)
	applyHistorySnapshot(st, []ruijieTerminal{{Name: "phone", MAC: "aa:bb:cc:dd:ee:ff", IP: "192.168.110.9", APHost: "192.168.110.4", APLabel: "E1600"}}, 2000)
	applyHistorySnapshot(st, nil, 3000)
	if len(st.Events) != 3 || st.Events[0].Kind != "online" || st.Events[1].Kind != "roam" || st.Events[2].Kind != "offline" {
		t.Fatalf("events=%+v", st.Events)
	}
	if st.Devices["aa:bb:cc:dd:ee:ff"].Roams != 1 {
		t.Fatalf("roams not counted")
	}
}
