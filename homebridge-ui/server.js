import path from 'node:path';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';

class VacuulaMatterUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.onRequest('/robots', this.getRobots.bind(this));
    this.onRequest('/test-emptying', this.queueEmptyingTest.bind(this));
    this.ready();
  }

  async getRobots(payload = {}) {
    const baseUrl = String(payload.baseUrl || '').replace(/\/+$/, '');
    if (!/^https?:\/\/[^/]+/i.test(baseUrl)) {
      throw new RequestError('Bitte eine gültige Vacuula-Server-URL konfigurieren.', { status: 400 });
    }
    const response = await fetch(baseUrl + '/api/robots', { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new RequestError('Vacuula antwortet mit HTTP ' + response.status + '.', { status: response.status });
    const robots = await response.json();
    return {
      robots: Object.entries(robots || {})
        .filter(([, robot]) => robot?.type === 'neato.gen3' && robot.connected === true)
        .map(([serial, robot]) => ({ serial, name: robot.name || serial })),
    };
  }

  async queueEmptyingTest(payload = {}) {
    const serial = String(payload.serial || '').trim();
    if (!serial || serial.length > 128 || /[\\/\0]/.test(serial)) {
      throw new RequestError('Ungültige Roboter-Seriennummer.', { status: 400 });
    }
    await mkdir(this.homebridgeStoragePath, { recursive: true });
    const file = path.join(this.homebridgeStoragePath, 'vacuula-matter-test-' + encodeURIComponent(serial) + '.json');
    try {
      await readFile(file, 'utf8');
      throw new RequestError('Für diesen Roboter ist bereits ein Test vorgemerkt.', { status: 409 });
    } catch (error) {
      if (error instanceof RequestError) throw error;
      if (error.code !== 'ENOENT') throw error;
    }
    const temporaryFile = file + '.tmp';
    await writeFile(temporaryFile, JSON.stringify({ serial, createdAt: Date.now() }), 'utf8');
    await rename(temporaryFile, file);
    return { queued: true, serial };
  }
}

(() => new VacuulaMatterUiServer())();
