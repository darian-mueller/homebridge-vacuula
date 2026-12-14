# Homebridge Vacuula Matter

A Homebridge platform plugin that exposes multiple Neato Botvac Gen3 robots connected to a local Vacuula server as independent Matter Robotic Vacuum Cleaner (RVC) devices.

## Features

- Automatic discovery and independent registration of all connected Neato Gen3 robots through Vacuula.
- Independent status, battery, room-map cache and command handlers for every robot.
- Optional serial-number allow-list to select exactly which robots are exposed.
- Native Matter robotic-vacuum accessory registration.
- Start whole-home cleaning, pause, resume and return to base.
- Battery percentage and operational-state reporting.
- Room selection through Matter Service Area when Vacuula exposes enabled polygon zones.
- Optional automatic dustbin-emptying routine with cumulative cleaning time per robot, a preconfigured Vacuula zone, dustbin-removal detection and a Homebridge Settings test button.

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

Use this command to install homebridge-vacuula to your server:

    npm install -g git+https://github.com/darian-mueller/homebridge-vacuula.git


## Configure

After installation, add the VacuulaMatter platform in the Homebridge UI. The configuration schema provides these fields:

| Field | Description | Default |
|---|---|---|
| baseUrl | Vacuula server URL including port 8050 | http://192.168.2.100:8050 |
| robotSerials | Optional list of serial numbers; empty automatically exposes every connected Gen3 robot | empty |
| robotSerial | Legacy single-robot setting; use robotSerials for multiple robots | empty |
| pollInterval | Status polling interval, seconds (5–60) | 10 |
| mapRefreshInterval | Refresh room maps, seconds (60–3600) | 300 |
| cleaningMode | Default cleaning mode: `normal` (Neato Turbo) or `eco` | `normal` (Turbo) |
| robotSettings | Per-robot automatic-emptying enablement, cumulative cleaning-time threshold and exact Vacuula zone name | empty (disabled) |

Example platform entry:

    {
      "platform": "VacuulaMatter",
      "name": "VacuulaMatter",
      "baseUrl": "http://192.168.2.50:8050",
      "robotSerials": [],
      "pollInterval": 10,
      "mapRefreshInterval": 300,
      "cleaningMode": "normal"
    }

The plugin refuses to start its polling loop if Matter is not enabled or the RVC device type is unavailable.

Navigation modes are not showed in Apple Home.

### Automatic dustbin emptying

Add an entry under **Per-robot automatic emptying** for each robot that should use the feature. Set its serial number, enable the feature, choose a cumulative cleaning-time threshold (default 60 minutes), and enter the exact name of a zone already configured in Vacuula. Zone names must resolve to exactly one enabled polygon boundary across that robot's maps.

The **Test automatic emptying** button in the Homebridge Settings UI queues the same routine as if the time threshold had just been reached. It does not alter the accumulated cleaning-time counter. The test is per robot and is not exposed as an Apple Home control.

## Network security

Vacuula's standard API routes do not provide authentication. Keep port 8050 on the trusted LAN: do not port-forward it, expose it through a public reverse proxy, or make it Internet-accessible. Restrict access to trusted devices where practical.

## Tests and compatibility
Fully testet with Neato D7, should also work with other gen3 robots.

## License

MIT
