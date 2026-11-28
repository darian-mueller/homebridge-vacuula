const PLUGIN_NAME = 'homebridge-vacuula-matter';
const PLATFORM_NAME = 'VacuulaMatter';
const GEN3 = 'neato.gen3';

const ROBOT_STATE = { IDLE: 1, BUSY: 2, PAUSED: 3, ERROR: 4 };
const ROBOT_ACTION = { DOCKING: 4 };
const CLEANING_CATEGORY = { HOUSE: 2, MAP: 4 };
const CLEANING_MODE = { ECO: 1, NORMAL: 2 };
const NAVIGATION_MODE_NORMAL = 1;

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
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    if (payload.data && typeof payload.data === 'object') return payload.data;
    if (payload.response && typeof payload.response === 'object') return payload.response;
  }
  return payload;
}

export function normalizeRobotList(payload) {
  const data = unwrapPayload(payload);
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

export function chooseRobot(robots, serial = '') {
  const entries = Object.entries(normalizeRobotList(robots))
    .filter(([, robot]) => robot && robot.type === GEN3);
  if (serial) return entries.find(([key]) => key === serial) || null;
  return entries.find(([, robot]) => robot.connected === true) || entries[0] || null;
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
    this.pollInterval = clamp(this.config.pollInterval ?? 10, 5, 60) * 1000;
    this.mapRefreshInterval = clamp(this.config.mapRefreshInterval ?? 300, 60, 3600) * 1000;
    this.cleaningMode = this.config.cleaningMode === 'eco' ? CLEANING_MODE.ECO : CLEANING_MODE.NORMAL;

    this.accessory = null;
    this.uuid = null;
    this.timer = null;
    this.stopped = false;
    this.polling = false;
    this.lastMapRefresh = 0;
    this.zoneLookup = new Map();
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
      this.poll().catch((error) => this.log.error('Initial Vacuula poll failed: %s', error.message));
      this.scheduleNext();
    });
    this.api.on('shutdown', () => {
      this.stopped = true;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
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
    }, this.pollInterval);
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
    const payload = unwrapPayload(await this.request('/robot/' + encodeURIComponent(serial) + '/maps'));
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.maps)) return payload.maps;
    return [];
  }

  async refreshAreas(serial) {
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

      const boundaries = Array.isArray(response?.boundaries)
        ? response.boundaries
        : Array.isArray(response?.data?.boundaries) ? response.data.boundaries : [];
      const usableZones = boundaries.filter((boundary) =>
        boundary && boundary.type === 'polygon' && boundary.enabled !== false &&
        (typeof boundary.id === 'string' || typeof boundary.id === 'number')
      );

      if (usableZones.length > 0) {
        supportedMaps.push({ mapId: matterMapId, name: cleanLabel(map.name, 'Neato map') });
      }
      for (const zone of usableZones) {
        const areaId = stableMatterId('area:' + mapKey + ':' + zone.id);
        const areaName = cleanLabel(zone.name, 'Room');
        supportedAreas.push({
          areaId,
          mapId: matterMapId,
          areaInfo: { locationInfo: { locationName: areaName } },
        });
        nextZoneLookup.set(areaId, { mapId: mapKey, zoneId: zone.id, name: areaName });
      }
    }

    this.zoneLookup = nextZoneLookup;
    this.lastMapRefresh = Date.now();
    if (this.accessory) {
      await this.matter.updateAccessoryState(this.uuid, this.matter.clusterNames.ServiceArea, {
        supportedMaps,
        supportedAreas,
        selectedAreas: [],
        currentArea: null,
        progress: [],
        estimatedEndTime: null,
      });
    }
  }

  initialClusters() {
    return {
      rvcRunMode: {
        supportedModes: [
          { label: 'Idle', mode: 0, modeTags: [{ value: 16384 }] },
          { label: 'Cleaning', mode: 1, modeTags: [{ value: 16385 }] },
        ],
        currentMode: 0,
      },
      rvcCleanMode: {
        supportedModes: [{ label: 'Vacuum', mode: 0, modeTags: [{ value: 16385 }] }],
        currentMode: 0,
      },
      rvcOperationalState: {
        operationalStateList: [
          { operationalStateId: 0, operationalStateLabel: 'Stopped' },
          { operationalStateId: 1, operationalStateLabel: 'Running' },
          { operationalStateId: 2, operationalStateLabel: 'Paused' },
          { operationalStateId: 3, operationalStateLabel: 'Error' },
          { operationalStateId: 64, operationalStateLabel: 'Seeking charger' },
          { operationalStateId: 65, operationalStateLabel: 'Charging' },
          { operationalStateId: 66, operationalStateLabel: 'Docked' },
        ],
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

  async registerRobot(serial, robot, state) {
    const name = cleanLabel(robot.name, 'Neato Botvac D7');
    this.uuid = this.api.hap.uuid.generate('vacuula-matter:' + serial);
    const accessory = {
      UUID: this.uuid,
      displayName: name,
      deviceType: this.matter.deviceTypes.RoboticVacuumCleaner,
      serialNumber: serial,
      manufacturer: 'Neato',
      model: cleanLabel(robot.model, 'Botvac D7 Connected (Gen3)'),
      softwareVersion: String(state?.meta?.firmware || 'Unknown'),
      context: { serial, robotType: GEN3 },
      clusters: this.initialClusters(),
      handlers: {
        rvcRunMode: {
          changeToMode: async (request) => {
            const newMode = Number(request?.newMode);
            if (newMode === 1) await this.startHouseCleaning(serial);
            else if (newMode === 0) await this.sendCommand(serial, { cmd: 'sendToBase' });
            else throw new Error('Unsupported RVC run mode: ' + newMode);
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
              await this.startHouseCleaning(serial);
              return;
            }
            if (areaIds.length !== 1) {
              throw new Error('Vacuula Gen3 supports only one selected room per cleaning run at present.');
            }
            const zone = this.zoneLookup.get(Number(areaIds[0]));
            if (!zone) throw new Error('The selected room is no longer available. Wait for map refresh and try again.');
            await this.sendCommand(serial, {
              cmd: 'startCleaning',
              params: {
                category: CLEANING_CATEGORY.MAP,
                mode: this.cleaningMode,
                navigationMode: NAVIGATION_MODE_NORMAL,
                mapId: zone.mapId,
                boundaryId: zone.zoneId,
              },
            });
          },
        },
      },
    };

    await this.matter.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    this.accessory = accessory;
    this.log.info('Registered %s (%s) as a Matter robotic vacuum cleaner.', name, serial);
  }

  async startHouseCleaning(serial) {
    await this.sendCommand(serial, {
      cmd: 'startCleaning',
      params: {
        category: CLEANING_CATEGORY.HOUSE,
        mode: this.cleaningMode,
        navigationMode: NAVIGATION_MODE_NORMAL,
      },
    });
  }

  async updateState(state) {
    if (!this.accessory || !state) return;
    const details = state.details || {};
    const operationalState = mapRobotState(state);
    const isActive = operationalState === OPERATIONAL.RUNNING ||
      operationalState === OPERATIONAL.PAUSED ||
      operationalState === OPERATIONAL.SEEKING_CHARGER;

    await this.matter.updateAccessoryState(this.uuid, this.matter.clusterNames.RvcRunMode, {
      currentMode: isActive ? 1 : 0,
    });
    await this.matter.updateAccessoryState(this.uuid, this.matter.clusterNames.RvcOperationalState, {
      operationalState,
    });

    const battery = mapBatteryState(details.charge, Boolean(details.isCharging));
    if (battery) {
      await this.matter.updateAccessoryState(this.uuid, this.matter.clusterNames.PowerSource, {
        status: 0,
        batPresent: true,
        ...battery,
        batReplacementNeeded: false,
        batFunctionalWhileCharging: true,
      });
    }
  }

  async poll() {
    if (this.stopped || this.polling || !this.matter) return;
    this.polling = true;
    try {
      const robots = await this.getRobotList();
      const selected = chooseRobot(robots, this.robotSerial);
      if (!selected) {
        const now = Date.now();
        if (now - this.lastOfflineLog > 60000) {
          this.log.warn(this.robotSerial
            ? 'Configured Neato Gen3 robot %s was not found in Vacuula.'
            : 'No Neato Gen3 robot was found in Vacuula.');
          this.lastOfflineLog = now;
        }
        return;
      }

      const [serial, robot] = selected;
      if (!robot.connected) {
        const now = Date.now();
        if (now - this.lastOfflineLog > 60000) {
          this.log.warn('Neato Gen3 robot %s is currently disconnected from Vacuula; waiting for connection.', serial);
          this.lastOfflineLog = now;
        }
        return;
      }

      const state = await this.getRobotState(serial);
      if (!this.accessory) {
        try {
          await this.refreshAreas(serial);
        } catch (error) {
          this.log.warn('Initial Neato room discovery failed: %s', error.message);
        }
        await this.registerRobot(serial, robot, state);
      } else if (this.accessory.context.serial !== serial) {
        this.log.warn('The selected robot changed from %s to %s. Restart Homebridge to recreate the Matter accessory.', this.accessory.context.serial, serial);
        return;
      }

      if (state) await this.updateState(state);
      if (Date.now() - this.lastMapRefresh >= this.mapRefreshInterval) {
        try {
          await this.refreshAreas(serial);
        } catch (error) {
          this.log.debug('Room/map refresh failed: %s', error.message);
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
