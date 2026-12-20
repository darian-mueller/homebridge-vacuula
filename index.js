import path from 'node:path';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';

const PLUGIN_NAME = 'homebridge-vacuula-matter';
const PLATFORM_NAME = 'VacuulaMatter';
const GEN3 = 'neato.gen3';

const ROBOT_STATE = { IDLE: 1, BUSY: 2, PAUSED: 3, ERROR: 4 };
const ROBOT_ACTION = { DOCKING: 4 };
const CLEANING_CATEGORY = { HOUSE: 2, MAP: 4 };
export const CLEANING_MODE = Object.freeze({ ECO: 1, NORMAL: 2 });
export const NAVIGATION_MODE = Object.freeze({ NORMAL: 1, EXTRA_CARE: 2, DEEP: 3 });

const MATTER_CLEAN_MODES = Object.freeze([
  { mode: 0, label: 'Turbo', cleaningMode: CLEANING_MODE.NORMAL, navigationMode: NAVIGATION_MODE.NORMAL },
  { mode: 1, label: 'Eco', cleaningMode: CLEANING_MODE.ECO, navigationMode: NAVIGATION_MODE.NORMAL },
  { mode: 2, label: 'Turbo - Extra Care', cleaningMode: CLEANING_MODE.NORMAL, navigationMode: NAVIGATION_MODE.EXTRA_CARE },
  { mode: 3, label: 'Eco - Extra Care', cleaningMode: CLEANING_MODE.ECO, navigationMode: NAVIGATION_MODE.EXTRA_CARE },
  { mode: 4, label: 'Turbo - Deep', cleaningMode: CLEANING_MODE.NORMAL, navigationMode: NAVIGATION_MODE.DEEP },
  { mode: 5, label: 'Eco - Deep', cleaningMode: CLEANING_MODE.ECO, navigationMode: NAVIGATION_MODE.DEEP },
]);

export function mapMatterCleanMode(mode) {
  const value = Number(mode);
  const selected = MATTER_CLEAN_MODES.find((entry) => entry.mode === value);
  return selected ? {
    cleaningMode: selected.cleaningMode,
    navigationMode: selected.navigationMode,
  } : null;
}

export function supportsDeepNavigation(robot, state) {
  const descriptor = [robot?.model, robot?.name, state?.meta?.modelName].filter(Boolean).join(' ');
  return /botvacd7connected|d7connected|\bd7\b/i.test(descriptor);
}

export function getMatterCleanModes(supportsDeep = true) {
  return MATTER_CLEAN_MODES
    .filter(({ navigationMode }) => supportsDeep || navigationMode !== NAVIGATION_MODE.DEEP)
    .map(({ mode, label, cleaningMode }) => ({
      label,
      mode,
      modeTags: [
        { value: 16385 }, // Vacuum
        ...(cleaningMode === CLEANING_MODE.ECO ? [{ value: 4 }] : []), // LowEnergy
      ],
    }));
}

export function createMatterCleanModeState(supportsDeep = true, currentMode = 0) {
  return {
    supportedModes: getMatterCleanModes(supportsDeep),
    currentMode,
  };
}

export function createStartCleaningParams(category, cleaningMode, navigationMode, zone = null) {
  const params = { category, mode: cleaningMode, navigationMode };
  if (zone) {
    params.mapId = zone.mapId;
    params.boundaryId = zone.zoneId;
  }
  return params;
}

export const OPERATIONAL = Object.freeze({
  STOPPED: 0, RUNNING: 1, PAUSED: 2, ERROR: 3,
  SEEKING_CHARGER: 64, CHARGING: 65, DOCKED: 66,
});

export function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, number));
}

export function stableMatterId(value) {
  const input = String(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) || 1;
}

export function cleanLabel(value, fallback = 'Neato') {
  const label = String(value || '').trim().replace(/\s+/g, ' ');
  return (label || fallback).slice(0, 60);
}

export function unwrapPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;

  // A native Neato Gen3 getRobotState response contains both a top-level
  // "data" object and the actual state/details fields at the same level.
  // Do not mistake that protocol-level "data" field for an API envelope.
  const isNeatoState = [
    'state', 'details', 'action', 'cleaning',
    'availableCommands', 'availableServices', 'meta',
  ].some((key) => Object.hasOwn(payload, key));
  if (isNeatoState) return payload;

  // API envelopes may contain either objects or arrays (for example maps).
  if (payload.data && typeof payload.data === 'object') {
    return unwrapPayload(payload.data);
  }
  if (payload.response && typeof payload.response === 'object') {
    return unwrapPayload(payload.response);
  }
  return payload;
}

export function normalizeRobotList(payload) {
  const data = unwrapPayload(payload);
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

// Match Vacuula's Gen3 UI: only enabled persistent maps contribute rooms.
export function normalizePersistentMaps(payload) {
  const data = unwrapPayload(payload);
  const maps = Array.isArray(data) ? data : Array.isArray(data?.maps) ? data.maps : [];
  return maps.filter((map) => map && map.enabled === true &&
    map.id !== undefined && map.id !== null);
}

// Gen3 boundaries are returned inside the robot response's data envelope.
export function normalizeMapBoundaries(payload) {
  const data = unwrapPayload(payload);
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.boundaries)) return data.boundaries;
  if (Array.isArray(data?.data?.boundaries)) return data.data.boundaries;
  return [];
}

export function chooseRobot(robots, serial = '') {
  const entries = Object.entries(normalizeRobotList(robots))
    .filter(([, robot]) => robot && robot.type === GEN3);
  if (serial) return entries.find(([key]) => key === serial) || null;
  return entries.find(([, robot]) => robot.connected === true) || entries[0] || null;
}

export function chooseRobots(robots, serials = []) {
  const entries = Object.entries(normalizeRobotList(robots))
    .filter(([serial, robot]) => robot && robot.type === GEN3 &&
      robot.connected === true && (!serials.length || serials.includes(serial)));
  return entries;
}

export function createOperationalStateList() {
  return [0, 1, 2, 3, 64, 65, 66].map((operationalStateId) => ({ operationalStateId }));
}

export function isActivelyCleaning(payload) {
  const state = unwrapPayload(payload);
  if (!state || Number(state.state) !== ROBOT_STATE.BUSY) return false;
  return [1, 2, 3, 11].includes(Number(state.action));
}

export function isRobotDocking(payload) {
  const state = unwrapPayload(payload);
  return Boolean(state && Number(state.action) === ROBOT_ACTION.DOCKING);
}

export function hasDustbinMissingError(payload) {
  const state = unwrapPayload(payload);
  return Boolean(state && state.error === 'dustbin_missing');
}

export function mapRobotState(payload) {
  const state = unwrapPayload(payload);
  if (!state || typeof state !== 'object') return OPERATIONAL.STOPPED;
  const details = state.details || {};
  const robotState = Number(state.state);
  const action = Number(state.action);

  if (robotState === ROBOT_STATE.ERROR) return OPERATIONAL.ERROR;
  if (robotState === ROBOT_STATE.PAUSED) return OPERATIONAL.PAUSED;
  if (action === ROBOT_ACTION.DOCKING) return OPERATIONAL.SEEKING_CHARGER;
  if (details.isCharging) return OPERATIONAL.CHARGING;
  if (details.isDocked) return OPERATIONAL.DOCKED;
  if (robotState === ROBOT_STATE.BUSY) return OPERATIONAL.RUNNING;
  return OPERATIONAL.STOPPED;
}

export function mapBatteryState(charge, isCharging = false) {
  // Number(null) and Number('') both evaluate to zero. Treat missing battery
  // telemetry as unavailable instead of publishing a false 0% battery level.
  if (charge === null || charge === undefined || charge === '' || typeof charge === 'boolean') return null;
  const value = Number(charge);
  if (!Number.isFinite(value)) return null;
  const percent = clamp(value, 0, 100);
  return {
    batPercentRemaining: Math.round(percent * 2),
    batChargeLevel: percent <= 10 ? 2 : percent <= 20 ? 1 : 0,
    batChargeState: isCharging ? 1 : percent >= 100 ? 2 : 3,
  };
}

class VacuulaMatterPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.config = config || {};
    this.api = api;
    this.matter = api.matter;
    this.baseUrl = String(this.config.baseUrl || '').replace(/\/+$/, '');
    this.robotSerial = String(this.config.robotSerial || '').trim();
    this.robotSerials = Array.isArray(this.config.robotSerials)
      ? this.config.robotSerials.map((value) => String(value).trim()).filter(Boolean)
      : [];
    if (this.robotSerial && this.robotSerials.length === 0) this.robotSerials = [this.robotSerial];
    this.pollInterval = clamp(this.config.pollInterval ?? 10, 5, 60) * 1000;
    this.mapRefreshInterval = clamp(this.config.mapRefreshInterval ?? 300, 60, 3600) * 1000;
    this.cleaningMode = this.config.cleaningMode === 'eco' ? CLEANING_MODE.ECO : CLEANING_MODE.NORMAL;

    this.robotSettings = new Map(
      (Array.isArray(this.config.robotSettings) ? this.config.robotSettings : [])
        .filter((entry) => entry && typeof entry.serial === 'string' && entry.serial.trim())
        .map((entry) => [entry.serial.trim(), {
          enabled: entry.automaticEmptyingEnabled === true,
          thresholdMinutes: clamp(entry.thresholdMinutes ?? 60, 1, 1440),
          zoneName: String(entry.zoneName || '').trim(),
        }]),
    );
    this.robotSerials = Array.from(new Set([
      ...this.robotSerials,
      ...this.robotSettings.keys(),
    ]));

    this.storageDirectory = this.api.user?.storagePath?.() || process.cwd();
    this.persistenceFile = path.join(this.storageDirectory, 'vacuula-matter-state.json');
    this.testRequestDirectory = this.storageDirectory;
    this.persistedRobotState = {};
    this.stateLoaded = false;
    this.lastPersistAt = 0;

    this.robots = new Map();
    this.timer = null;
    this.stopped = false;
    this.polling = false;
    this.lastOfflineLog = 0;

    if (!this.baseUrl || !/^https?:\/\//i.test(this.baseUrl)) {
      this.log.error('Invalid Vacuula URL. Set baseUrl to a local address such as http://192.168.2.50:8050.');
      return;
    }
    if (!api.isMatterEnabled() || !this.matter) {
      this.log.error('Matter is not enabled for this Homebridge bridge. Enable Matter in the bridge settings, then restart Homebridge.');
      return;
    }
    if (!this.matter.deviceTypes?.RoboticVacuumCleaner) {
      this.log.error('This Homebridge installation does not expose the Matter RoboticVacuumCleaner device type.');
      return;
    }

    this.log.info('Vacuula Matter platform initialized. Vacuula endpoint: %s', this.baseUrl);
    this.api.on('didFinishLaunching', () => {
      this.loadPersistentState()
        .then(() => this.poll())
        .catch((error) => this.log.error('Initial Vacuula poll failed: %s', error.message));
      this.scheduleNext();
    });
    this.api.on('shutdown', () => {
      this.stopped = true;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.savePersistentState(true).catch((error) => this.log.warn('Could not save Neato state on shutdown: %s', error.message));
    });
  }

  scheduleNext() {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      try {
        await this.poll();
      } catch (error) {
        this.log.warn('Vacuula polling failed: %s', error.message);
      } finally {
        this.scheduleNext();
      }
    }, this.hasActiveEmptying() ? Math.min(this.pollInterval, 2000) : this.pollInterval);
  }

  async request(path, options = {}) {
    const response = await fetch(this.baseUrl + '/api' + path, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error('HTTP ' + response.status + ' from Vacuula: ' + body.slice(0, 240));
    if (!body) return null;
    try {
      return JSON.parse(body);
    } catch {
      throw new Error('Vacuula returned invalid JSON for ' + path);
    }
  }

  async getRobotList() {
    return normalizeRobotList(await this.request('/robots'));
  }

  async sendCommand(serial, command) {
    return this.request('/robot/' + encodeURIComponent(serial) + '/command', {
      method: 'POST',
      body: JSON.stringify(command),
    });
  }

  async getRobotState(serial) {
    return unwrapPayload(await this.sendCommand(serial, { cmd: 'getRobotState' }));
  }

  async getMaps(serial) {
    return normalizePersistentMaps(
      await this.request('/robot/' + encodeURIComponent(serial) + '/maps'),
    );
  }

  async refreshAreas(context) {
    const { serial } = context;
    const maps = await this.getMaps(serial);
    const supportedMaps = [];
    const supportedAreas = [];
    const nextZoneLookup = new Map();

    for (const map of maps.slice(0, 12)) {
      if (!map || map.id === undefined || map.id === null) continue;
      const mapKey = String(map.id);
      const matterMapId = stableMatterId('map:' + mapKey);
      let response;
      try {
        response = unwrapPayload(await this.sendCommand(serial, {
          cmd: 'getMapBoundaries',
          params: { mapId: mapKey },
        }));
      } catch (error) {
        this.log.debug('Could not read boundaries for map %s: %s', mapKey, error.message);
        continue;
      }

      const boundaries = normalizeMapBoundaries(response);
      const usableZones = boundaries.filter((boundary) =>
        boundary && boundary.type === 'polygon' && boundary.enabled !== false &&
        (typeof boundary.id === 'string' || typeof boundary.id === 'number')
      );

      if (usableZones.length > 0) {
        supportedMaps.push({ mapId: matterMapId, name: cleanLabel(map.name, 'Neato map') });
      }
      for (const zone of usableZones) {
        const areaId = stableMatterId('area:' + mapKey + ':' + zone.id);
        const areaName = String(zone.name || 'Room').trim().replace(/\s+/g, ' ');
        supportedAreas.push({
          areaId,
          mapId: matterMapId,
          areaInfo: { locationInfo: { locationName: areaName } },
        });
        nextZoneLookup.set(areaId, { mapId: mapKey, zoneId: zone.id, name: areaName });
      }
    }

    context.zoneLookup = nextZoneLookup;
    context.lastMapRefresh = Date.now();
    if (context.accessory) {
      await this.matter.updateAccessoryState(context.uuid, this.matter.clusterNames.ServiceArea, {
        supportedMaps,
        supportedAreas,
        selectedAreas: [],
        currentArea: null,
        progress: [],
        estimatedEndTime: null,
      });
    }
  }

  initialClusters(context) {
    return {
      rvcRunMode: {
        supportedModes: [
          { label: 'Idle', mode: 0, modeTags: [{ value: 16384 }] },
          { label: 'Cleaning', mode: 1, modeTags: [{ value: 16385 }] },
        ],
        currentMode: 0,
      },
      rvcCleanMode: {
        supportedModes: getMatterCleanModes(context.supportsDeepNavigation),
        currentMode: context.matterCleanMode ?? (context.cleaningMode === CLEANING_MODE.ECO ? 1 : 0),
      },
      rvcOperationalState: {
        // Matter only permits OperationalStateLabel for manufacturer-specific IDs
        // (0x80-0xBF). These are standard RVC states, so omit labels.
        operationalStateList: createOperationalStateList(),
        operationalState: OPERATIONAL.STOPPED,
      },
      powerSource: {
        status: 0,
        order: 0,
        description: 'Neato battery',
        batPresent: true,
        batPercentRemaining: 0,
        batChargeLevel: 0,
        batChargeState: 0,
        batReplacementNeeded: false,
        batReplaceability: 0,
        batFunctionalWhileCharging: true,
        batTimeToFullCharge: null,
        batChargingCurrent: null,
      },
      serviceArea: {
        supportedMaps: [],
        supportedAreas: [],
        selectedAreas: [],
        currentArea: null,
        estimatedEndTime: null,
        progress: [],
      },
    };
  }

  async registerRobot(context, robot, state) {
    const { serial } = context;
    const name = cleanLabel(robot.name, 'Neato Botvac D7');
    context.supportsDeepNavigation = supportsDeepNavigation(robot, state);
    context.uuid = this.matter.uuid.generate('vacuula-matter:' + serial);
    const accessory = {
      UUID: context.uuid,
      displayName: name,
      deviceType: this.matter.deviceTypes.RoboticVacuumCleaner,
      serialNumber: serial,
      manufacturer: 'Neato',
      model: cleanLabel(robot.model, 'Botvac D7 Connected (Gen3)'),
      softwareVersion: String(state?.meta?.firmware || 'Unknown'),
      context: { serial, robotType: GEN3 },
      clusters: this.initialClusters(context),
      handlers: {
        rvcRunMode: {
          changeToMode: async (request) => {
            const newMode = Number(request?.newMode);
            if (newMode === 1) await this.startHouseCleaning(serial, context.cleaningMode, context.navigationMode);
            else if (newMode === 0) await this.sendCommand(serial, { cmd: 'sendToBase' });
            else throw new Error('Unsupported RVC run mode: ' + newMode);
          },
        },
        rvcCleanMode: {
          changeToMode: async (request) => {
            const newMode = Number(request?.newMode);
            const selectedMode = mapMatterCleanMode(newMode);
            if (selectedMode === null) {
              throw new Error('Unsupported RVC clean mode: ' + newMode);
            }
            // Both parameters are passed to Vacuula when the next cleaning run starts.
            context.cleaningMode = selectedMode.cleaningMode;
            context.navigationMode = selectedMode.navigationMode;
            context.matterCleanMode = newMode;
            await this.matter.updateAccessoryState(context.uuid, this.matter.clusterNames.RvcCleanMode, {
              currentMode: newMode,
            });
          },
        },
        rvcOperationalState: {
          pause: async () => this.sendCommand(serial, { cmd: 'pauseCleaning' }),
          resume: async () => this.sendCommand(serial, { cmd: 'resumeCleaning' }),
          goHome: async () => this.sendCommand(serial, { cmd: 'sendToBase' }),
        },
        serviceArea: {
          selectAreas: async (request) => {
            const areaIds = Array.isArray(request?.newAreas) ? request.newAreas : [];
            if (areaIds.length === 0) {
              await this.startHouseCleaning(serial, context.cleaningMode, context.navigationMode);
              return;
            }
            if (areaIds.length !== 1) {
              throw new Error('Vacuula Gen3 supports only one selected room per cleaning run at present.');
            }
            const zone = context.zoneLookup.get(Number(areaIds[0]));
            if (!zone) throw new Error('The selected room is no longer available. Wait for map refresh and try again.');
            await this.sendCommand(serial, {
              cmd: 'startCleaning',
              params: createStartCleaningParams(
                CLEANING_CATEGORY.MAP,
                context.cleaningMode,
                context.navigationMode ?? NAVIGATION_MODE.NORMAL,
                zone,
              ),
            });
          },
        },
      },
    };

    await this.matter.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    context.accessory = accessory;

    // Homebridge preserves cached Matter cluster state for restored accessories.
    // The clusters passed to registerPlatformAccessories() only initialize new
    // accessories, so explicitly publish the current supported clean-mode list
    // after every registration (including after a Homebridge restart).
    await this.matter.updateAccessoryState(
      context.uuid,
      this.matter.clusterNames.RvcCleanMode,
      createMatterCleanModeState(
        context.supportsDeepNavigation,
        context.matterCleanMode ?? (context.cleaningMode === CLEANING_MODE.ECO ? 1 : 0),
      ),
    );
    this.log.info('Registered %s (%s) as a Matter robotic vacuum cleaner.', name, serial);
  }

  async startHouseCleaning(serial, cleaningMode = this.cleaningMode, navigationMode = NAVIGATION_MODE.NORMAL) {
    await this.sendCommand(serial, {
      cmd: 'startCleaning',
      params: createStartCleaningParams(CLEANING_CATEGORY.HOUSE, cleaningMode, navigationMode),
    });
  }

  async updateState(context, state) {
    if (!context.accessory || !state) return;
    const details = state.details || {};
    const operationalState = mapRobotState(state);
    const isActive = operationalState === OPERATIONAL.RUNNING ||
      operationalState === OPERATIONAL.PAUSED ||
      operationalState === OPERATIONAL.SEEKING_CHARGER;

    await this.matter.updateAccessoryState(context.uuid, this.matter.clusterNames.RvcRunMode, {
      currentMode: isActive ? 1 : 0,
    });
    await this.matter.updateAccessoryState(context.uuid, this.matter.clusterNames.RvcOperationalState, {
      operationalState,
    });

    const battery = mapBatteryState(details.charge, Boolean(details.isCharging));
    if (battery) {
      await this.matter.updateAccessoryState(context.uuid, this.matter.clusterNames.PowerSource, {
        status: 0,
        batPresent: true,
        ...battery,
        batReplacementNeeded: false,
        batFunctionalWhileCharging: true,
      });
    }
  }


  hasActiveEmptying() {
    return Array.from(this.robots.values()).some((context) =>
      context.emptyingState && context.emptyingState !== 'idle'
    );
  }

  getEmptyingSettings(serial) {
    return this.robotSettings.get(serial) || {
      enabled: false,
      thresholdMinutes: 60,
      zoneName: '',
    };
  }

  testRequestPath(serial) {
    return path.join(this.testRequestDirectory, 'vacuula-matter-test-' + encodeURIComponent(serial) + '.json');
  }

  async loadPersistentState() {
    if (this.stateLoaded) return;
    try {
      const content = await readFile(this.persistenceFile, 'utf8');
      const parsed = JSON.parse(content);
      this.persistedRobotState = parsed && typeof parsed === 'object' && parsed.robots && typeof parsed.robots === 'object'
        ? parsed.robots
        : {};
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.log.warn('Could not load persisted Neato cleaning times: %s', error.message);
      }
      this.persistedRobotState = {};
    }
    this.stateLoaded = true;
  }

  async savePersistentState(force = false) {
    if (!this.stateLoaded) return;
    if (!force && Date.now() - this.lastPersistAt < 15000) return;
    const snapshot = { version: 1, robots: {} };
    for (const [serial, context] of this.robots) {
      snapshot.robots[serial] = {
        cleaningSeconds: Math.max(0, Number(context.cleaningSeconds) || 0),
        emptyingRequired: Boolean(context.emptyingRequired),
        emptyingState: context.emptyingState || 'idle',
        emptyingIsTest: Boolean(context.emptyingIsTest),
      };
    }
    await mkdir(this.storageDirectory, { recursive: true });
    const temporaryFile = this.persistenceFile + '.tmp';
    await writeFile(temporaryFile, JSON.stringify(snapshot, null, 2), 'utf8');
    await rename(temporaryFile, this.persistenceFile);
    this.persistedRobotState = snapshot.robots;
    this.lastPersistAt = Date.now();
  }

  async consumeTestRequest(context) {
    const file = this.testRequestPath(context.serial);
    let request;
    try {
      request = JSON.parse(await readFile(file, 'utf8'));
      await unlink(file);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.log.warn('Could not read automatic-emptying test request for %s: %s', context.serial, error.message);
      }
      return;
    }

    if (Date.now() - Number(request.createdAt || 0) > 10 * 60 * 1000) {
      this.log.warn('Ignoring expired automatic-emptying test request for %s.', context.serial);
      return;
    }
    if (context.emptyingState !== 'idle') {
      this.log.warn('Ignoring test request for %s because an emptying cycle is already active.', context.serial);
      return;
    }

    context.emptyingRequired = true;
    context.emptyingIsTest = true;
    context.emptyingState = 'pending';
    context.lastEmptyingStartAttempt = 0;
    this.log.info('Manual automatic-emptying test requested for Neato %s.', context.serial);
    await this.savePersistentState(true);
  }

  async startEmptyingZone(context, state) {
    const settings = this.getEmptyingSettings(context.serial);
    if (!settings.zoneName) {
      throw new Error('No Vacuula zone name is configured for this robot.');
    }

    await this.refreshAreas(context);
    const matches = Array.from(context.zoneLookup.values()).filter((zone) =>
      zone.name.trim().toLocaleLowerCase() === settings.zoneName.toLocaleLowerCase()
    );
    if (matches.length === 0) {
      throw new Error('Vacuula zone "' + settings.zoneName + '" was not found on any map.');
    }
    if (matches.length > 1) {
      throw new Error('Vacuula zone name "' + settings.zoneName + '" is ambiguous. Use a unique zone name.');
    }

    const zone = matches[0];
    const response = await this.sendCommand(context.serial, {
      cmd: 'startCleaning',
      params: createStartCleaningParams(
        CLEANING_CATEGORY.MAP,
        context.cleaningMode,
        context.navigationMode ?? NAVIGATION_MODE.NORMAL,
        zone,
      ),
    });
    if (response?.result && response.result !== 'ok') {
      throw new Error('Vacuula rejected the zone-cleaning command: ' + response.result);
    }

    context.emptyingState = 'going_to_zone';
    context.lastEmptyingStartAttempt = 0;
    this.log.info('Neato %s started its automatic-emptying zone "%s".', context.serial, settings.zoneName);
    await this.savePersistentState(true);
  }

  async processAutomaticEmptying(context, state) {
    await this.consumeTestRequest(context);

    const settings = this.getEmptyingSettings(context.serial);
    const now = Date.now();
    const cleaning = isActivelyCleaning(state);

    const shouldAccumulate = settings.enabled &&
      (context.emptyingState === 'idle' ||
       (context.emptyingState === 'pending' && context.emptyingIsTest));
    if (context.lastCleaningSampleAt && shouldAccumulate) {
      // Include the final interval when a cleaning run ends between two polls.
      const elapsed = Math.max(0, Math.min(now - context.lastCleaningSampleAt, this.pollInterval * 2));
      context.cleaningSeconds += elapsed / 1000;
    }
    context.lastCleaningSampleAt = cleaning ? now : null;

    if (settings.enabled && context.emptyingState === 'idle' &&
        context.cleaningSeconds >= settings.thresholdMinutes * 60) {
      context.emptyingRequired = true;
      context.emptyingIsTest = false;
      context.emptyingState = 'pending';
      this.log.info(
        'Neato %s reached its automatic-emptying threshold (%d minutes).',
        context.serial,
        settings.thresholdMinutes,
      );
      await this.savePersistentState(true);
    }

    if (context.emptyingState === 'idle') {
      await this.savePersistentState();
      return;
    }

    if (context.emptyingState === 'pending') {
      // Do not interrupt an active clean, a manual pause, an error, or a return
      // already in progress. Start immediately when the robot is idle/docked.
      if (cleaning || Number(state.state) === ROBOT_STATE.PAUSED ||
          Number(state.state) === ROBOT_STATE.ERROR || Number(state.state) === ROBOT_STATE.BUSY ||
          isRobotDocking(state)) {
        await this.savePersistentState();
        return;
      }

      if (now - (context.lastEmptyingStartAttempt || 0) < 60000) return;
      context.lastEmptyingStartAttempt = now;
      try {
        await this.startEmptyingZone(context, state);
      } catch (error) {
        this.log.warn('Could not start automatic-emptying zone for Neato %s: %s', context.serial, error.message);
      }
      await this.savePersistentState(true);
      return;
    }

    if (context.emptyingState === 'going_to_zone' && isRobotDocking(state)) {
      const response = await this.sendCommand(context.serial, { cmd: 'pauseCleaning' });
      if (response?.result && response.result !== 'ok') {
        this.log.warn('Vacuula did not confirm pause for Neato %s: %s', context.serial, response.result);
        return;
      }
      context.emptyingState = 'waiting_for_bin';
      this.log.info('Neato %s is returning from its emptying zone; pause command sent.', context.serial);

      if (state.availableServices?.findMe) {
        try {
          await this.sendCommand(context.serial, { cmd: 'findMe' });
        } catch (error) {
          this.log.debug('Could not play Neato %s locate sound: %s', context.serial, error.message);
        }
      }
      await this.savePersistentState(true);
      return;
    }

    if (context.emptyingState === 'waiting_for_bin' && hasDustbinMissingError(state)) {
      // The robot reports this Vacuula Gen3 state when its dustbin is removed.
      // Resume is sent once; the robot itself blocks motion while the bin is absent.
      // Persist the one-shot transition before sending. Even if Vacuula returns
      // an error because the bin is still absent, do not spam repeated commands.
      context.emptyingState = 'resume_sent';
      await this.savePersistentState(true);
      try {
        const response = await this.sendCommand(context.serial, { cmd: 'resumeCleaning' });
        if (response?.result && response.result !== 'ok') {
          this.log.warn('Vacuula returned %s to the one-time resume command for Neato %s; waiting for the robot to continue when ready.', response.result, context.serial);
        } else {
          this.log.info('Neato %s reported dustbin_missing; one resume command was sent.', context.serial);
        }
      } catch (error) {
        this.log.warn('The one-time resume command for Neato %s failed: %s. It will not be repeated automatically.', context.serial, error.message);
      }
      return;
    }

    if (context.emptyingState === 'resume_sent') {
      if (state.error !== 'dustbin_missing' && isRobotDocking(state)) {
        context.emptyingState = 'returning_to_dock';
        await this.savePersistentState(true);
      }
      if (state.error !== 'dustbin_missing' && state.details?.isDocked === true) {
        await this.finishEmptying(context);
        return;
      }
    }

    if (context.emptyingState === 'returning_to_dock' && state.details?.isDocked === true) {
      await this.finishEmptying(context);
      return;
    }

    await this.savePersistentState();
  }

  async finishEmptying(context) {
    const wasTest = Boolean(context.emptyingIsTest);
    if (!wasTest) context.cleaningSeconds = 0;
    context.emptyingRequired = false;
    context.emptyingIsTest = false;
    context.emptyingState = 'idle';
    context.lastCleaningSampleAt = null;
    context.lastEmptyingStartAttempt = 0;
    this.log.info(
      'Neato %s completed its automatic-emptying cycle%s.',
      context.serial,
      wasTest ? ' (test run; cleaning-time counter preserved)' : '',
    );
    await this.savePersistentState(true);
  }

  async poll() {
    if (this.stopped || this.polling || !this.matter) return;
    this.polling = true;
    try {
      await this.loadPersistentState();
      const robots = await this.getRobotList();
      const selected = chooseRobots(robots, this.robotSerials);
      if (selected.length === 0) {
        const now = Date.now();
        if (now - this.lastOfflineLog > 60000) {
          this.log.warn(this.robotSerials.length
            ? 'None of the configured Neato Gen3 robots is currently connected to Vacuula.'
            : 'No connected Neato Gen3 robots were found in Vacuula.');
          this.lastOfflineLog = now;
        }
        return;
      }

      for (const [serial, robot] of selected) {
        let context = this.robots.get(serial);
        if (!context) {
          context = {
            serial,
            uuid: null,
            accessory: null,
            zoneLookup: new Map(),
            cleaningMode: this.cleaningMode,
            navigationMode: NAVIGATION_MODE.NORMAL,
            matterCleanMode: this.cleaningMode === CLEANING_MODE.ECO ? 1 : 0,
            lastMapRefresh: 0,
            lastOfflineLog: 0,
            cleaningSeconds: Math.max(0, Number(this.persistedRobotState?.[serial]?.cleaningSeconds) || 0),
            emptyingRequired: Boolean(this.persistedRobotState?.[serial]?.emptyingRequired),
            emptyingState: this.persistedRobotState?.[serial]?.emptyingState || 'idle',
            emptyingIsTest: Boolean(this.persistedRobotState?.[serial]?.emptyingIsTest),
            lastCleaningSampleAt: null,
            lastEmptyingStartAttempt: 0,
          };
          this.robots.set(serial, context);
        }

        try {
          const state = await this.getRobotState(serial);
          if (!context.accessory) {
            // Register first: refreshAreas() publishes ServiceArea state only
            // when the Matter accessory already exists. Previously the initial
            // discovery ran before registration and its room list was discarded.
            await this.registerRobot(context, robot, state);
            try {
              await this.refreshAreas(context);
            } catch (error) {
              this.log.warn('Initial room discovery failed for Neato %s: %s', serial, error.message);
            }
          }

          if (state) {
            await this.updateState(context, state);
            await this.processAutomaticEmptying(context, state);
          }
          if (Date.now() - context.lastMapRefresh >= this.mapRefreshInterval) {
            try {
              await this.refreshAreas(context);
            } catch (error) {
              this.log.debug('Room/map refresh failed for Neato %s: %s', serial, error.message);
            }
          }
        } catch (error) {
          const now = Date.now();
          if (now - context.lastOfflineLog > 60000) {
            this.log.warn('Could not update Neato Gen3 robot %s: %s', serial, error.message);
            context.lastOfflineLog = now;
          }
        }
      }
    } finally {
      this.polling = false;
    }
  }
}

export default (api) => {
  api.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, VacuulaMatterPlatform);
};
