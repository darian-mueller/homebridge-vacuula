import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import plugin from '../index.js';

test('Homebridge plugin entry point is an ES module default export', () => {
  assert.equal(typeof plugin, 'function');
});

test('package metadata declares supported Homebridge and Node versions', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.engines.homebridge, '>=2.5.0');
  assert.equal(pkg.engines.node, '>=22.12.0');
  assert.ok(pkg.keywords.includes('supports-matter'));
});

test('Config UI schema registers the correct platform alias', () => {
  const schema = JSON.parse(readFileSync(new URL('../config.schema.json', import.meta.url), 'utf8'));
  assert.equal(schema.pluginAlias, 'VacuulaMatter');
  assert.equal(schema.pluginType, 'platform');
  assert.ok(schema.schema.required.includes('baseUrl'));
  assert.equal(schema.customUi, true);
  assert.equal(schema.singular, true);
  assert.equal(schema.schema.properties.robotSettings.type, 'array');
});
