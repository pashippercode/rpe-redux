/**
 * Exercises blockArea lock scoping across diffCharts, changeLockKeys, and
 * findCollaborationLockConflicts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { changeLockKeys, diffCharts } from "../../core/collaboration/changes.ts";
import { leaseScope } from "../../core/collaboration/leases.ts";
import { findCollaborationLockConflicts } from "../../core/collaboration/lockCheck.ts";

function chart() {
  return {
    META: { name: "room" },
    BPMList: [{ startTime: [0, 0, 1], bpm: 120 }],
    judgeLineList: [
      {
        id: "L1",
        Name: "Line 1",
        notes: [{ id: "N1", positionX: 1 }],
        eventLayers: [],
      },
    ],
    blockAreaList: [
      {
        id: "B1",
        Name: "Area 1",
        bottomLeft: { x: 0, y: 0 },
        topRight: { x: 1, y: 1 },
        appearTime: [0, 0, 1],
        disappearTime: [1, 0, 1],
        activeIntervals: [],
        moveXEvents: [{ id: "E1", startTime: [0, 0, 1], endTime: [1, 0, 1], start: 0, end: 10 }],
        moveYEvents: [],
        rotateEvents: [],
        scaleXEvents: [],
        scaleYEvents: [],
      },
      {
        id: "B2",
        Name: "Area 2",
        bottomLeft: { x: 2, y: 2 },
        topRight: { x: 3, y: 3 },
        appearTime: [0, 0, 1],
        disappearTime: [1, 0, 1],
        activeIntervals: [],
        moveXEvents: [],
        moveYEvents: [],
        rotateEvents: [],
        scaleXEvents: [],
        scaleYEvents: [],
      },
    ],
  };
}

function roomState(locks, now = 1_000) {
  return {
    roomId: "ROOM1",
    memberId: "self",
    locks: locks.map((lock) => ({
      ownerId: "peer",
      scope: leaseScope(lock.id),
      expiresAt: now + 15_000,
      ...lock,
    })),
  };
}

test("diffCharts addresses block areas by id and changeLockKeys scopes them to blockArea:<id>", () => {
  const base = chart();
  const renamed = structuredClone(base);
  renamed.blockAreaList[0].Name = "Renamed";
  const renameChanges = diffCharts(base, renamed);
  assert.deepEqual(
    renameChanges.map((change) => change.path),
    ["/blockAreaList/$B1/Name"],
  );
  assert.deepEqual(changeLockKeys(renameChanges), {
    chart: false,
    lines: [],
    objects: ["blockArea:B1"],
    acquire: ["blockArea:B1"],
  });

  const added = structuredClone(base);
  added.blockAreaList.push({
    ...structuredClone(base.blockAreaList[0]),
    id: "B3",
    Name: "Area 3",
  });
  const addChanges = diffCharts(base, added);
  assert.deepEqual(
    addChanges.map((change) => [change.op, change.path]),
    [["add", "/blockAreaList/$B3"]],
  );
  assert.deepEqual(changeLockKeys(addChanges), {
    chart: false,
    lines: [],
    objects: ["blockArea:B3"],
    acquire: ["blockArea:B3"],
  });

  const removed = structuredClone(base);
  removed.blockAreaList.pop();
  const removeChanges = diffCharts(base, removed);
  assert.deepEqual(
    removeChanges.map((change) => [change.op, change.path]),
    [["remove", "/blockAreaList/$B2"]],
  );
  assert.deepEqual(changeLockKeys(removeChanges), {
    chart: false,
    lines: [],
    objects: ["blockArea:B2"],
    acquire: ["blockArea:B2"],
  });

  const eventEdited = structuredClone(base);
  eventEdited.blockAreaList[0].moveXEvents[0].end = 25;
  assert.deepEqual(changeLockKeys(diffCharts(base, eventEdited)), {
    chart: false,
    lines: [],
    objects: ["blockArea:B1"],
    acquire: ["blockArea:B1"],
  });

  assert.deepEqual(changeLockKeys([{ op: "set", path: "/blockAreaList", before: [], after: [] }]), {
    chart: true,
    lines: [],
    objects: [],
    acquire: ["chart"],
  });
  assert.deepEqual(
    changeLockKeys([{ op: "set", path: "/blockAreaList/0/Name", before: "A", after: "B" }]),
    {
      chart: true,
      lines: [],
      objects: [],
      acquire: ["chart"],
    },
  );

  // Existing judgeLineList behavior remains unchanged.
  assert.deepEqual(
    changeLockKeys([{ op: "set", path: "/judgeLineList/$L1/Name", before: "A", after: "B" }]),
    {
      chart: false,
      lines: ["line:L1"],
      objects: [],
      acquire: ["line:L1"],
    },
  );
  assert.deepEqual(
    changeLockKeys([
      { op: "set", path: "/judgeLineList/$L1/notes/$N1/positionX", before: 1, after: 2 },
    ]),
    {
      chart: false,
      lines: ["line:L1"],
      objects: ["obj:N1"],
      acquire: ["obj:N1"],
    },
  );
  assert.deepEqual(changeLockKeys([{ op: "remove", path: "/judgeLineList/$L1", before: {} }]), {
    chart: true,
    lines: ["line:L1"],
    objects: [],
    acquire: ["chart"],
  });
});

test("peer line lock does not conflict with editing a block area", () => {
  const base = chart();
  const next = structuredClone(base);
  next.blockAreaList[0].Name = "Edited";
  const conflicts = findCollaborationLockConflicts(
    roomState([{ id: "line:L1" }], 1_000),
    base,
    next,
    [],
    1_000,
  );
  assert.deepEqual(conflicts, []);
});

test("peer blockArea lock blocks same area and chart-wide writes, allows other areas and lines", () => {
  const base = chart();
  const state = roomState([{ id: "blockArea:B1" }], 1_000);

  const editB1 = structuredClone(base);
  editB1.blockAreaList[0].Name = "Blocked";
  assert.deepEqual(findCollaborationLockConflicts(state, base, editB1, [], 1_000), [
    { id: "blockArea:B1", ownerId: "peer", scope: "object" },
  ]);

  const editB1Event = structuredClone(base);
  editB1Event.blockAreaList[0].moveXEvents[0].end = 42;
  assert.deepEqual(findCollaborationLockConflicts(state, base, editB1Event, [], 1_000), [
    { id: "blockArea:B1", ownerId: "peer", scope: "object" },
  ]);

  const editB2 = structuredClone(base);
  editB2.blockAreaList[1].Name = "Allowed";
  assert.deepEqual(findCollaborationLockConflicts(state, base, editB2, [], 1_000), []);

  const editLine = structuredClone(base);
  editLine.judgeLineList[0].Name = "Allowed line";
  assert.deepEqual(findCollaborationLockConflicts(state, base, editLine, [], 1_000), []);

  const editMeta = structuredClone(base);
  editMeta.META.name = "chart-wide";
  assert.deepEqual(findCollaborationLockConflicts(state, base, editMeta, [], 1_000), [
    { id: "blockArea:B1", ownerId: "peer", scope: "object" },
  ]);
});

test("peer chart lock blocks editing a block area", () => {
  const base = chart();
  const next = structuredClone(base);
  next.blockAreaList[0].Name = "Blocked by chart";
  const conflicts = findCollaborationLockConflicts(
    roomState([{ id: "chart" }], 1_000),
    base,
    next,
    [],
    1_000,
  );
  assert.deepEqual(conflicts, [{ id: "chart", ownerId: "peer", scope: "chart" }]);
});

test("affectedObjectIds matches bare and prefixed blockArea ids and nested event ids", () => {
  const base = chart();
  const state = roomState([{ id: "blockArea:B1" }], 1_000);

  assert.deepEqual(findCollaborationLockConflicts(state, base, base, ["B1"], 1_000), [
    { id: "blockArea:B1", ownerId: "peer", scope: "object" },
  ]);
  assert.deepEqual(findCollaborationLockConflicts(state, base, base, ["blockArea:B1"], 1_000), [
    { id: "blockArea:B1", ownerId: "peer", scope: "object" },
  ]);
  assert.deepEqual(findCollaborationLockConflicts(state, base, base, ["B2"], 1_000), []);
  assert.deepEqual(findCollaborationLockConflicts(state, base, base, ["line:L1"], 1_000), []);

  const eventEdited = structuredClone(base);
  eventEdited.blockAreaList[0].moveXEvents[0].end = 99;
  assert.deepEqual(
    findCollaborationLockConflicts(
      roomState([{ id: "obj:E1" }], 1_000),
      base,
      eventEdited,
      [],
      1_000,
    ),
    [{ id: "obj:E1", ownerId: "peer", scope: "object" }],
  );
});
