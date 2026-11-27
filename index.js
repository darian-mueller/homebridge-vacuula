'use strict';

const PLUGIN_NAME = 'homebridge-vacuula-matter';
const PLATFORM_NAME = 'VacuulaMatter';

const GEN3 = 'neato.gen3';
const ROBOT_STATE = { IDLE: 1, BUSY: 2, PAUSED: 3, ERROR: 4 };
const ROBOT_ACTION = { DOCKING: 4 };
const CLEANING_CATEGORY = { HOUSE: 2, MAP: 4 };
const CLEANING_MODE = { ECO: 1, NORMAL: 2 };
const NAVIGATION_MODE_NORMAL = 1;

const OPERATIONAL = {
  STOPPED: 0, RUNNING: 1, PAUSED: 2, ERROR: 3,
  SEEKING_CHARGER: 64, CHARGING: 65, DOCKED: 66,
};

function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, number));
}

function stableMatterId(value) {
  const input = String(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) || 1;
}

function cleanLabel(value, fallback) {
  const label = String(value || '').trim().replace(/\s+/g, ' ');
  return (label || fallback).slice(0, 60);
}

class VacuulaMatterPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.config = config || {};
    this.api = api;
    this.matter = api.matter;
    this.baseUrl = String(this.config.baseUrl || '').replace(/\/+$/, '');
    this.robotSerial = String(this.config.robotSerial || '').trim();
    this.pollInterval = clamp(this.config.pollInterval || 10, 5, 60) * 1000;
    this.mapRefreshInterval = clamp(this.config.mapRefreshInterval || 300, 60, 3600) * 1000;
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
    if (!this.matter.deviceTypes || !this.matter.deviceTypes.RoboticVacuumCleaner) {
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

  async request(path, options) {
    const url = this.baseUrl + '/api' + path;
    const response = await fetch(url, {
      ...(options || {}),
      headers: { 'content-type': 'application/json', ...((options && options.headers) || {}) },
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error('HTTP ' + response.status + ' from Vacuula: ' + body.slice(0, 240));
    if (!body) return null;
    try { return JSON.parse(body); }
    catch { throw new Error('Vacuula returned invalid JSON for ' + path); }
  }

  async getRobotList() {
    const data = await this.request('/robots');
    return data && typeof data === 'object' ? data : {};
  }

  chooseRobot(robots) {
    const entries = Object.entries(robots).filter(([, robot]) => robot && robot.type === GEN3);
    if (this.robotSerial) return entries.find(([serial]) => serial === this.robotSerial) || null;
    return entries.find(([, robot]) => robot.connected) || entries[0] || null;
  }

  async sendCommand(serial, command) {
    return this.request('/robot/' + encodeURIComponent(serial) + '/command', {
      method: 'POST', body: JSON.stringify(command),
    });
  }

  async getRobotState(serial) {
    return this.sendCommand(serial, { cmd: 'getRobotState' });
  }

  async getMaps(serial) {
    const data = await this.request('/robot/' + encodeURIComponent(serial) + '/maps');
    return Array.isArray(data) ? data : [];
  }

  async refreshAreas(serial) {
    const maps = await this.getMaps(serial);
    const supportedMaps = [];
    const supportedAreas = [];
    const nextZoneLookup = new Map();

    for (const map of maps.slice(0, 12)) {
      if (!map || !map.id) continue;
      const mapKey = String(map.id);
      const matterMapId = stableMatterId('map:' + mapKey);
      let response;
      try {
        response = await this.sendCommand(serial, {
          cmd: 'getMapBoundaries', params: { mapId: mapKey },
        });
      } catch (error) {
        this.log.debug('Could not read boundaries for map %s: %s', mapKey, error.message);
        continue;
      }

      const boundaries = response && response.data && Array.isArray(response.data.boundaries)
        ? response.data.boundaries : [];
      const usableZones = boundaries.filter((boundary) =>
        boundary && boundary.type === 'polygon' && boundary.enabled !== false &&
        typeof boundary.id === 'string'
      );

      if (usableZones.length > 0) {
        supportedMaps.push({ mapId: matterMapId, name: cleanLabel(map.name, 'Neato map') });
      }
      for (const zone of usableZones) {
        const areaId = stableMatterId('area:' + mapKey + ':' + zone.id);
        const areaName = cleanLabel(zone.name, 'Room');
        supportedAreas.push({
          areaId, mapId: matterMapId,
          areaInfo: { locationInfo: { locationName: areaName } },
        });
        nextZoneLookup.set(areaId, { mapId: mapKey, zoneId: zone.id, name: areaName });
      }
    }

    this.zoneLookup = nextZoneLookup;
    this.lastMapRefresh = Date.now();
    if (this.accessory) {
      await this.matter.updateAccessoryState(this.uuid, 'serviceArea', {
        supportedMaps, supportedAreas, selectedAreas: [], currentArea: null,
        progress: [], estimatedEndTime: null,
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
        status: 0, order: 0, description: 'Neato battery',
        batPresent: true, batPercentRemaining: 0, batChargeLevel: 0,
        batChargeState: 0, batReplacementNeeded: false, batReplaceability: 0,
        batFunctionalWhileCharging: true, batTimeToFullCharge: null,
        batChargingCurrent: null,
      },
      serviceArea: {
        supportedMaps: [], supportedAreas: [], selectedAreas: [],
        currentArea: null, estimatedEndTime: null, progress: [],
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
      model: 'Botvac D7 Connected (Gen3)',
      softwareVersion: state && state.meta && state.meta.firmware ? String(state.meta.firmware) : 'Unknown',
      context: { serial, robotType: GEN3 },
      clusters: this.initialClusters(),
      handlers: {
        rvcRunMode: {
          changeToMode: async (request) => {
            const newMode = Number(request && request.newMode);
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
            const areaIds = Array.isArray(request && request.newAreas) ? request.newAreas : [];
            if (areaIds.length === 0) {
              await this.startHouseCleaning(serial);
              return;
            }
            if (areaIds.length !== 1) {
              throw new Error('This Neato Gen3 integration supports one room per cleaning run.');
            }
            const zone = this.zoneLookup.get(Number(areaIds[0]));
            if (!zone) throw new Error('The selected room is no longer available. Refresh the map list and try again.');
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
    const battery = clamp(details.charge, 0, 100);
    const robotState = Number(state.state);
    const action = Number(state.action);

    let operationalState = OPERATIONAL.STOPPED;
    if (robotState === ROBOT_STATE.ERROR) operationalState = OPERATIONAL.ERROR;
    else if (robotState === ROBOT_STATE.PAUSED) operationalState = OPERATIONAL.PAUSED;
    else if (action === ROBOT_ACTION.DOCKING) operationalState = OPERATIONAL.SEEKING_CHARGER;
    else if (details.isDocked) operationalState = OPERATIONAL.DOCKED;
    else if (details.isCharging) operationalState = OPERATIONAL.CHARGING;
    else if (robotState === ROBOT_STATE.BUSY) operationalState = OPERATIONAL.RUNNING;

    const isRunning = operationalState === OPERATIONAL.RUNNING ||
      operationalState === OPERATIONAL.PAUSED ||
      operationalState === OPERATIONAL.SEEKING_CHARGER;

    await this.matter.updateAccessoryState(this.uuid, 'rvcRunMode', { currentMode: isRunning ? 1 : 0 });
    await this.matter.updateAccessoryState(this.uuid, 'rvcOperationalState', { operationalState });
    await this.matter.updateAccessoryState(this.uuid, 'powerSource', {
      status: 0, batPresent: true,
      batPercentRemaining: Math.round(battery * 2),
      batChargeLevel: Math.round(battery),
      batChargeState: details.isCharging ? 1 : (battery >= 100 ? 2 : 3),
      batReplacementNeeded: false, batFunctionalWhileCharging: true,
    });
  }

  async poll() {
    if (this.stopped || this.polling || !this.matter) return;
    this.polling = true;
    try {
      const robots = await this.getRobotList();
      const selected = this.chooseRobot(robots);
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
          this.log.warn('Neato Gen3 robot %s is currently disconnected from Vacuula.', serial);
          this.lastOfflineLog = now;
        }
      }

      let state = null;
      try { state = await this.getRobotState(serial); }
      catch (error) { this.log.debug('Could not read current robot state: %s', error.message); }

      if (!this.accessory) {
        try { await this.refreshAreas(serial); }
        catch (error) { this.log.debug('Initial room discovery failed: %s', error.message); }
        await this.registerRobot(serial, robot, state);
      } else if (this.accessory.context.serial !== serial) {
        this.log.warn('The selected robot changed from %s to %s. Restart Homebridge to recreate the Matter accessory.', this.accessory.context.serial, serial);
        return;
      }

      if (state) await this.updateState(state);
      if (Date.now() - this.lastMapRefresh >= this.mapRefreshInterval) {
        try { await this.refreshAreas(serial); }
        catch (error) { this.log.debug('Room/map refresh failed: %s', error.message); }
      }
    } finally {
      this.polling = false;
    }
  }
}

module.exports = (api) => {
  api.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, VacuulaMatterPlatform);
};
