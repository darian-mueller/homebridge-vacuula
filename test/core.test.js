import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLEANING_MODE, NAVIGATION_MODE, OPERATIONAL, chooseRobot, chooseRobots, cleanLabel, createOperationalStateList, createMatterCleanModeState, createStartCleaningParams, getMatterCleanModes, mapBatteryState, mapMatterCleanMode, mapRobotState, supportsDeepNavigation,
  normalizeRobotList, normalizePersistentMaps, normalizeMapBoundaries, stableMatterId, unwrapPayload, isActivelyCleaning, isRobotDocking, hasDustbinMissingError,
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

test('persistent map discovery only exposes enabled maps with valid IDs', () => {
  const maps = [
    { id: 'map-enabled', name: 'Ground floor', enabled: true },
    { id: 'map-disabled', name: 'Old map', enabled: false },
    { id: 'map-missing-flag', name: 'Incomplete map' },
    { name: 'Map without ID', enabled: true },
  ];
  assert.deepEqual(normalizePersistentMaps(maps), [maps[0]]);
  assert.deepEqual(normalizePersistentMaps({ data: maps }), [maps[0]]);
  assert.deepEqual(normalizePersistentMaps({ data: { maps } }), [maps[0]]);
});

test('Gen3 map boundaries are extracted from Vacuula command response envelopes', () => {
  const boundaries = [
    { id: 'kitchen', name: 'Kitchen', type: 'polygon', enabled: true },
    { id: 'hall', name: 'Hall', type: 'polygon', enabled: true },
  ];
  assert.deepEqual(normalizeMapBoundaries({ data: { boundaries } }), boundaries);
  assert.deepEqual(normalizeMapBoundaries({ data: { data: { boundaries } } }), boundaries);
  assert.deepEqual(normalizeMapBoundaries({ response: { data: { boundaries } } }), boundaries);
  assert.deepEqual(normalizeMapBoundaries({ data: { boundaries: null } }), []);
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

test('Matter clean modes map all six Neato D7 cleaning/navigation combinations', () => {
  const expected = [
    { mode: 0, cleaningMode: CLEANING_MODE.NORMAL, navigationMode: NAVIGATION_MODE.NORMAL },
    { mode: 1, cleaningMode: CLEANING_MODE.ECO, navigationMode: NAVIGATION_MODE.NORMAL },
    { mode: 2, cleaningMode: CLEANING_MODE.NORMAL, navigationMode: NAVIGATION_MODE.EXTRA_CARE },
    { mode: 3, cleaningMode: CLEANING_MODE.ECO, navigationMode: NAVIGATION_MODE.EXTRA_CARE },
    { mode: 4, cleaningMode: CLEANING_MODE.NORMAL, navigationMode: NAVIGATION_MODE.DEEP },
    { mode: 5, cleaningMode: CLEANING_MODE.ECO, navigationMode: NAVIGATION_MODE.DEEP },
  ];

  for (const item of expected) {
    assert.deepEqual(mapMatterCleanMode(item.mode), {
      cleaningMode: item.cleaningMode,
      navigationMode: item.navigationMode,
    });
  }
  assert.equal(mapMatterCleanMode(6), null);
  assert.equal(mapMatterCleanMode(-1), null);
});

test('Matter clean-mode state can refresh a restored accessory with the complete mode list', () => {
  const state = createMatterCleanModeState(true, 0);
  assert.equal(state.currentMode, 0);
  assert.equal(state.supportedModes.length, 6);
  assert.deepEqual(state.supportedModes, getMatterCleanModes(true));

  const nonD7State = createMatterCleanModeState(false, 1);
  assert.equal(nonD7State.currentMode, 1);
  assert.equal(nonD7State.supportedModes.length, 4);
});

test('Matter exposes six correctly tagged D7 cleaning modes', () => {
  const modes = getMatterCleanModes();
  assert.equal(modes.length, 6);
  assert.deepEqual(modes.map(({ label }) => label), [
    'Turbo', 'Eco', 'Turbo - Extra Care', 'Eco - Extra Care', 'Turbo - Deep', 'Eco - Deep',
  ]);
  for (const mode of modes) {
    assert.ok(mode.modeTags.some((tag) => tag.value === 16385), 'every mode must include Vacuum tag');
  }
  assert.ok(modes[1].modeTags.some((tag) => tag.value === 4), 'Eco must include LowEnergy tag');
  assert.ok(modes.every((mode) => !mode.modeTags.some((tag) => tag.value === 16384)), 'navigation mode is not the Matter DeepClean tag');
});

test('whole-home and room commands preserve all six cleaning/navigation combinations', () => {
  const cases = [
    [CLEANING_MODE.NORMAL, NAVIGATION_MODE.NORMAL],
    [CLEANING_MODE.ECO, NAVIGATION_MODE.NORMAL],
    [CLEANING_MODE.NORMAL, NAVIGATION_MODE.EXTRA_CARE],
    [CLEANING_MODE.ECO, NAVIGATION_MODE.EXTRA_CARE],
    [CLEANING_MODE.NORMAL, NAVIGATION_MODE.DEEP],
    [CLEANING_MODE.ECO, NAVIGATION_MODE.DEEP],
  ];

  for (const [mode, navigationMode] of cases) {
    assert.deepEqual(
      createStartCleaningParams(2, mode, navigationMode),
      { category: 2, mode, navigationMode },
    );
    assert.deepEqual(
      createStartCleaningParams(4, mode, navigationMode, { mapId: 123, zoneId: 456 }),
      { category: 4, mode, navigationMode, mapId: 123, boundaryId: 456 },
    );
  }
});

test('Deep navigation is exposed only for identified D7 models', () => {
  assert.equal(supportsDeepNavigation({}, { meta: { modelName: 'BotVacD7Connected' } }), true);
  assert.equal(supportsDeepNavigation({ model: 'BotVacD7Connected' }), true);
  assert.equal(supportsDeepNavigation({ model: 'Neato Botvac D7 Connected' }), true);
  assert.equal(supportsDeepNavigation({ name: 'D7 upstairs' }), true);
  assert.equal(supportsDeepNavigation({ model: 'Botvac D5 Connected' }), false);
  assert.equal(supportsDeepNavigation({ model: 'Neato Gen3' }), false);
  assert.equal(getMatterCleanModes(false).length, 4);
  assert.equal(getMatterCleanModes(true).length, 6);
});

test('automatic-emptying state helpers distinguish cleaning, docking and missing dustbin', () => {
  assert.equal(isActivelyCleaning({ state: 2, action: 1 }), true);
  assert.equal(isActivelyCleaning({ state: 2, action: 11 }), true);
  assert.equal(isActivelyCleaning({ state: 2, action: 4 }), false);
  assert.equal(isActivelyCleaning({ state: 3, action: 1 }), false);
  assert.equal(isRobotDocking({ state: 2, action: 4 }), true);
  assert.equal(isRobotDocking({ state: 2, action: 1 }), false);
  assert.equal(hasDustbinMissingError({ error: 'dustbin_missing' }), true);
  assert.equal(hasDustbinMissingError({ alert: 'dustbin_full' }), false);
  assert.equal(hasDustbinMissingError({ error: undefined }), false);
});
