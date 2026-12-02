import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLEANING_MODE, OPERATIONAL, chooseRobot, chooseRobots, cleanLabel, createOperationalStateList, mapBatteryState, mapMatterCleanMode, mapRobotState, mapVacuulaCleanMode,
  normalizeRobotList, stableMatterId, unwrapPayload,
} from '../index.js';

test('stableMatterId is deterministic and returns a non-zero uint32', () => {
  const id = stableMatterId('area:map-1:zone-2');
  assert.equal(id, stableMatterId('area:map-1:zone-2'));
  assert.ok(Number.isInteger(id) && id > 0 && id <= 0xffffffff);
});

test('unwrapPayload accepts direct and wrapped API payloads without discarding Neato state fields', () => {
  const value = { state: 2 };
  assert.equal(unwrapPayload(value), value);
  assert.deepEqual(unwrapPayload({ data: value }), value);
  assert.deepEqual(unwrapPayload({ response: value }), value);

  // Native Neato Gen3 responses include an unrelated top-level data object.
  const nucleoState = {
    version: 1,
    result: 'ok',
    data: {},
    state: 2,
    action: 1,
    details: { charge: 73, isCharging: false },
  };
  assert.equal(unwrapPayload(nucleoState), nucleoState);
  assert.equal(unwrapPayload({ response: { data: nucleoState } }), nucleoState);
  assert.equal(mapRobotState(nucleoState), OPERATIONAL.RUNNING);

  // The same native state fields must carry charging through to Matter.
  const chargingState = {
    ...nucleoState,
    state: 1,
    action: 0,
    details: { charge: 73, isCharging: true, isDocked: true },
  };
  assert.equal(mapRobotState(chargingState), OPERATIONAL.CHARGING);
  assert.deepEqual(mapBatteryState(chargingState.details.charge, chargingState.details.isCharging), {
    batPercentRemaining: 146,
    batChargeLevel: 0,
    batChargeState: 1,
  });

  // Preserve array-valued API envelopes used by map discovery.
  const maps = [{ id: 'map-1' }, { id: 'map-2' }];
  assert.deepEqual(unwrapPayload({ data: maps }), maps);
  assert.deepEqual(unwrapPayload({ response: { data: maps } }), maps);
});

test('robot discovery selects connected Gen3 and honours explicit serial', () => {
  const robots = {
    old: { type: 'neato.gen3', connected: false },
    gen4: { type: 'neato.gen4', connected: true },
    d7: { type: 'neato.gen3', connected: true },
  };
  assert.deepEqual(chooseRobot(robots), ['d7', robots.d7]);
  assert.deepEqual(chooseRobot(robots, 'old'), ['old', robots.old]);
  assert.deepEqual(normalizeRobotList({ data: robots }), robots);
  assert.equal(chooseRobot(robots, 'missing'), null);
});

test('Matter operational state list omits labels for standard states', () => {
  const states = createOperationalStateList();
  assert.deepEqual(states.map((state) => state.operationalStateId), [0, 1, 2, 3, 64, 65, 66]);
  assert.ok(states.every((state) => !Object.hasOwn(state, 'operationalStateLabel')));
});

test('robot states map to Matter operational states', () => {
  assert.equal(mapRobotState({ state: 4 }), OPERATIONAL.ERROR);
  assert.equal(mapRobotState({ state: 3 }), OPERATIONAL.PAUSED);
  assert.equal(mapRobotState({ state: 2 }), OPERATIONAL.RUNNING);
  assert.equal(mapRobotState({ state: 1, details: { isDocked: true } }), OPERATIONAL.DOCKED);
  assert.equal(mapRobotState({ state: 1, details: { isCharging: true } }), OPERATIONAL.CHARGING);
  assert.equal(mapRobotState({ state: 1, action: 4 }), OPERATIONAL.SEEKING_CHARGER);
  assert.equal(mapRobotState({ state: 1 }), OPERATIONAL.STOPPED);
});

test('battery values use Matter half-percent units and charge-level enums', () => {
  assert.deepEqual(mapBatteryState(100, false), {
    batPercentRemaining: 200, batChargeLevel: 0, batChargeState: 2,
  });
  assert.deepEqual(mapBatteryState(15, true), {
    batPercentRemaining: 30, batChargeLevel: 1, batChargeState: 1,
  });
  assert.deepEqual(mapBatteryState(5, false), {
    batPercentRemaining: 10, batChargeLevel: 2, batChargeState: 3,
  });
  assert.equal(mapBatteryState(undefined), null);
  assert.equal(mapBatteryState(null), null);
  assert.equal(mapBatteryState(''), null);
  assert.equal(mapBatteryState(false), null);
});

test('cleanLabel trims whitespace and applies fallback', () => {
  assert.equal(cleanLabel('  Living   Room  '), 'Living Room');
  assert.equal(cleanLabel('', 'D7'), 'D7');
});

test('multi-robot discovery returns every connected Gen3 robot and supports an allow-list', () => {
  const robots = {
    d7a: { type: 'neato.gen3', connected: true },
    d7b: { type: 'neato.gen3', connected: true },
    offline: { type: 'neato.gen3', connected: false },
    gen4: { type: 'neato.gen4', connected: true },
  };
  assert.deepEqual(chooseRobots(robots).map(([serial]) => serial), ['d7a', 'd7b']);
  assert.deepEqual(chooseRobots(robots, ['d7b']).map(([serial]) => serial), ['d7b']);
  assert.deepEqual(chooseRobots(robots, ['missing']), []);
});

test('Matter clean modes map to Neato D7 Eco and Turbo profiles', () => {
  // Matter mode IDs are local to the accessory; Vacuula uses its Gen3 enum.
  assert.equal(mapMatterCleanMode(0), CLEANING_MODE.NORMAL); // Turbo
  assert.equal(mapMatterCleanMode(1), CLEANING_MODE.ECO);
  assert.equal(mapMatterCleanMode(2), null);
  assert.equal(mapVacuulaCleanMode(CLEANING_MODE.NORMAL), 0);
  assert.equal(mapVacuulaCleanMode(CLEANING_MODE.ECO), 1);
  assert.equal(mapVacuulaCleanMode(0), null);
});
