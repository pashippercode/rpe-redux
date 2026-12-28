// Tests for blockArea lock scoping and chart-wide conflict enforcement in the
// embedded collaboration room.

package collab

import (
	"reflect"
	"testing"
)

func collabBlockAreaTestChart() map[string]any {
	return map[string]any{
		"META": map[string]any{"name": "room"},
		"BPMList": []any{
			map[string]any{"beat": []any{0.0, 0.0, 1.0}, "bpm": 120.0},
		},
		"judgeLineList": []any{
			map[string]any{
				"id":          "L1",
				"Name":        "Line 1",
				"notes":       []any{},
				"eventLayers": []any{},
			},
		},
		"blockAreaList": []any{
			map[string]any{
				"id":   "B1",
				"Name": "Area 1",
				"moveXEvents": []any{
					map[string]any{"id": "E1", "start": 0.0, "end": 10.0},
				},
			},
			map[string]any{
				"id":          "B2",
				"Name":        "Area 2",
				"moveXEvents": []any{},
			},
		},
	}
}

func TestCollabLockKeysScopeBlockAreasWithoutEscalatingToChart(t *testing.T) {
	cases := []struct {
		name   string
		change collabChange
		want   collabLockKeys
	}{
		{
			name:   "set property",
			change: collabChange{Op: "set", Path: "/blockAreaList/$B1/Name"},
			want:   collabLockKeys{chart: false, lines: []string{}, objects: []string{"blockArea:B1"}},
		},
		{
			name:   "add area",
			change: collabChange{Op: "add", Path: "/blockAreaList/$B3"},
			want:   collabLockKeys{chart: false, lines: []string{}, objects: []string{"blockArea:B3"}},
		},
		{
			name:   "remove area",
			change: collabChange{Op: "remove", Path: "/blockAreaList/$B2"},
			want:   collabLockKeys{chart: false, lines: []string{}, objects: []string{"blockArea:B2"}},
		},
		{
			name:   "nested event edit",
			change: collabChange{Op: "set", Path: "/blockAreaList/$B1/moveXEvents/$E1/end"},
			want:   collabLockKeys{chart: false, lines: []string{}, objects: []string{"blockArea:B1"}},
		},
		{
			name:   "replace list",
			change: collabChange{Op: "set", Path: "/blockAreaList"},
			want:   collabLockKeys{chart: true, lines: []string{}, objects: []string{}},
		},
		{
			name:   "index path",
			change: collabChange{Op: "set", Path: "/blockAreaList/0/Name"},
			want:   collabLockKeys{chart: true, lines: []string{}, objects: []string{}},
		},
	}
	for _, tc := range cases {
		got := collabChangeLockKeys([]collabChange{tc.change})
		if !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("%s: got %+v, want %+v", tc.name, got, tc.want)
		}
	}
}

func TestCollabBlockAreaLockMatrixAndChartWideConflict(t *testing.T) {
	rooms := NewRooms()
	room, _, failure := rooms.create(
		collabProfile{Name: "Host", Color: "#ffffff"},
		collabBlockAreaTestChart(),
		"",
	)
	if failure != nil {
		t.Fatalf("create: %v", failure)
	}
	editor := collabJoinEditor(t, rooms, room)
	other := collabJoinEditor(t, rooms, room)

	// Peer holds line:L1; editing blockArea:B1 succeeds.
	if _, failure := rooms.acquireLocks(editor.ID, []string{"line:L1"}, 15000); failure != nil {
		t.Fatalf("acquire line:L1: %v", failure)
	}
	editB1 := []collabChange{{Op: "set", Path: "/blockAreaList/$B1/Name", Before: "Area 1", After: "Area 1b"}}
	if _, failure := rooms.commit(other.ID, "b1-under-line", "edit B1", editB1, ""); failure != nil {
		t.Fatalf("commit B1 under line lock: %v", failure)
	}
	rooms.releaseLocks(editor.ID, []string{"line:L1"})

	// Peer holds blockArea:B1 (mapped to object scope).
	locks, failure := rooms.acquireLocks(editor.ID, []string{"blockArea:B1"}, 15000)
	if failure != nil {
		t.Fatalf("acquire blockArea:B1: %v", failure)
	}
	if len(locks) != 1 || locks[0].Scope != "object" {
		t.Fatalf("blockArea lease = %+v, want object scope", locks)
	}

	editB1Again := []collabChange{{Op: "set", Path: "/blockAreaList/$B1/Name", Before: "Area 1b", After: "Blocked"}}
	if _, failure := rooms.commit(other.ID, "b1-blocked", "edit B1", editB1Again, ""); failure == nil || failure.Code != "locked" {
		t.Fatalf("commit B1 under B1 lock = %v, want locked", failure)
	}

	editB2 := []collabChange{{Op: "set", Path: "/blockAreaList/$B2/Name", Before: "Area 2", After: "Area 2b"}}
	if _, failure := rooms.commit(other.ID, "b2-allowed", "edit B2", editB2, ""); failure != nil {
		t.Fatalf("commit B2 under B1 lock: %v", failure)
	}

	editLine := []collabChange{{Op: "set", Path: "/judgeLineList/$L1/Name", Before: "Line 1", After: "Line 1b"}}
	if _, failure := rooms.commit(other.ID, "line-allowed", "edit L1", editLine, ""); failure != nil {
		t.Fatalf("commit L1 under B1 lock: %v", failure)
	}

	chartWide := []collabChange{{Op: "set", Path: "/META/name", Before: "room", After: "renamed"}}
	if _, failure := rooms.commit(other.ID, "meta-blocked", "rename chart", chartWide, ""); failure == nil || failure.Code != "locked" {
		t.Fatalf("chart-wide commit under B1 lock = %v, want locked", failure)
	}

	replaceList := []collabChange{{Op: "set", Path: "/blockAreaList", Before: room.Chart.(map[string]any)["blockAreaList"], After: []any{}}}
	if _, failure := rooms.commit(other.ID, "list-blocked", "replace list", replaceList, ""); failure == nil || failure.Code != "locked" {
		t.Fatalf("blockAreaList replace under B1 lock = %v, want locked", failure)
	}

	// Expired peer lock must not block chart-wide commits.
	rooms.mu.Lock()
	expired := room.Locks["blockArea:B1"]
	expired.ExpiresAt = 1
	room.Locks["blockArea:B1"] = expired
	rooms.mu.Unlock()
	if _, failure := rooms.commit(other.ID, "meta-after-expire", "rename chart", chartWide, ""); failure != nil {
		t.Fatalf("chart-wide commit after expiry: %v", failure)
	}

	// Peer holds chart lock; editing blockArea:B1 is blocked.
	if _, failure := rooms.acquireLocks(editor.ID, []string{"chart"}, 15000); failure != nil {
		t.Fatalf("acquire chart: %v", failure)
	}
	if _, failure := rooms.commit(other.ID, "b1-under-chart", "edit B1", editB1Again, ""); failure == nil || failure.Code != "locked" {
		t.Fatalf("commit B1 under chart lock = %v, want locked", failure)
	}
}
