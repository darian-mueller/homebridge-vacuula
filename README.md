# Homebridge Vacuula Matter

A Homebridge platform plugin that exposes a Neato Botvac Gen3 robot connected to a local Vacuula server as a Matter Robotic Vacuum Cleaner (RVC).

## Features

- Automatic discovery of connected Neato Gen3 robots through Vacuula.
- Native Matter robotic-vacuum accessory registration.
- Start whole-home cleaning, pause, resume and return to base.
- Battery percentage and operational-state reporting.
- Room selection through Matter Service Area when Vacuula exposes enabled polygon zones.
- No cloud account, relay or third-party npm dependency.

**Gen3 limitation:** Vacuula currently documents Gen3 multi-zone cleaning as still in development. This plugin therefore accepts exactly one room per cleaning run.

## Requirements

- Homebridge 2.5.0 or newer.
- Node.js 22.12 or newer.
- Matter enabled on the Homebridge bridge.
- A running Vacuula server reachable from the Homebridge host.
- A Neato Gen3 robot (including Botvac D7) configured to connect to Vacuula.
- Vacuula's standard API at the local server address, normally http://VACUULA-IP:8050.

Homebridge 2.5.0 is required because the robotic-vacuum Matter accessory is published as its own Matter node, with a separate pairing code/QR code. Older Homebridge versions may expose the RVC device type in the API but do not provide the required external-accessory publishing path.

## Install

The repository is currently private and this package has not been published to npm. Homebridge Config UI X cannot use the ChatGPT/GitHub account connection as credentials for a private GitHub checkout. Do not put a personal access token into a package URL: it can be retained in logs or package metadata.

A distributable package archive must be installed through a trusted method that has access to the private repository, or the owner must explicitly choose to publish the repository/package. Do not expose the Vacuula server API to the Internet.

## Configure

After installation, add the VacuulaMatter platform in the Homebridge UI. The configuration schema provides these fields:

| Field | Description | Default |
|---|---|---|
| baseUrl | Vacuula server URL including port 8050 | http://192.168.2.100:8050 |
| robotSerial | Optional exact robot serial; empty selects the first connected Gen3 robot | empty |
| pollInterval | Status polling interval, seconds (5–60) | 10 |
| mapRefreshInterval | Refresh room maps, seconds (60–3600) | 300 |
| cleaningMode | Default cleaning mode: normal or eco | normal |

Example platform entry:

    {
      "platform": "VacuulaMatter",
      "name": "VacuulaMatter",
      "baseUrl": "http://192.168.2.50:8050",
      "robotSerial": "",
      "pollInterval": 10,
      "mapRefreshInterval": 300,
      "cleaningMode": "normal"
    }

The plugin refuses to start its polling loop if Matter is not enabled or the RVC device type is unavailable.

## Network security

Vacuula's standard API routes do not provide authentication. Keep port 8050 on the trusted LAN: do not port-forward it, expose it through a public reverse proxy, or make it Internet-accessible. Restrict access to trusted devices where practical.

## Tests and compatibility

npm test runs Node's built-in test runner. It checks syntax at import time and tests payload normalization, robot discovery, state mapping, battery mapping and stable Matter IDs. CI runs the tests on Node.js 22 and 24.

Automated tests do not replace an end-to-end test with a live Neato D7, Vacuula server and Apple Home controller. The plugin is a development release until that real-device test is completed. Homebridge Matter is an uncertified implementation; Apple Home may show an uncertified-device warning or limit features.

## License

MIT
