# Homebridge Vacuula Matter

A Homebridge platform plugin that exposes a Neato Botvac Gen3 robot connected to a local Vacuula server as a Matter Robotic Vacuum Cleaner (RVC).

## Current scope

- Neato Gen3 robot discovery through Vacuula's local API.
- Matter RVC accessory registration through Homebridge's Matter API.
- Start whole-home cleaning.
- Pause, resume and return to the charging base.
- Battery percentage and operational state reporting.
- Room selection through Matter Service Area, where Vacuula exposes enabled polygon cleaning zones.

**Gen3 limitation:** Vacuula currently documents Gen3 multi-zone cleaning as still in development. This plugin therefore accepts exactly one room per cleaning run. It rejects a multi-room selection instead of pretending that it can execute it.

## Requirements

- Homebridge 2.x with Matter enabled on the bridge.
- Node.js 20 or newer.
- A running Vacuula server on the same trusted LAN as Homebridge.
- A Neato Gen3 robot (including Botvac D7) configured to connect to Vacuula.
- The Vacuula server must be reachable from the Homebridge host, normally at http://VACUULA-IP:8050.

## Configuration

Install the plugin, then add the VacuulaMatter platform in the Homebridge UI:

| Field | Description | Default |
|---|---|---|
| baseUrl | Vacuula server URL including port 8050 | http://192.168.2.100:8050 |
| robotSerial | Optional exact robot serial; empty selects the first Gen3 robot | empty |
| pollInterval | State polling interval, seconds (5–60) | 10 |
| mapRefreshInterval | Refresh room maps, seconds (60–3600) | 300 |
| cleaningMode | Default cleaning mode: normal or eco | normal |

Example:

```json
{
  "platform": "VacuulaMatter",
  "name": "VacuulaMatter",
  "baseUrl": "http://192.168.2.50:8050",
  "robotSerial": "",
  "pollInterval": 10,
  "mapRefreshInterval": 300,
  "cleaningMode": "normal"
}
```

The Homebridge bridge must have Matter enabled. This plugin does not create or enable the Matter bridge configuration automatically.

## Network and security

Vacuula's standard API routes do not provide authentication. Do not expose port 8050 to the Internet, do not configure port forwarding, and do not publish the Vacuula API through a public reverse proxy. Restrict access to trusted LAN devices where practical.

The plugin only makes outbound HTTP requests from Homebridge to the configured Vacuula URL. It does not use a cloud account, relay, tunnel, or external server.

## Implementation notes

The integration uses Vacuula's documented API routes: GET /api/robots, GET /api/robot/{serial}/maps, and POST /api/robot/{serial}/command. Gen3 commands use the documented command schema for getRobotState, getMapBoundaries, startCleaning, pauseCleaning, resumeCleaning, and sendToBase.

## Compatibility and testing status

The Matter RVC device type and relevant handler interfaces are present in Homebridge 2.2.1. The source in this repository has **not yet been tested end-to-end against a live Neato D7, Vacuula server, and Apple Home controller**. Room labels and Apple Home's presentation of Service Area features can vary by controller version. Treat this as a development release until that validation has been completed.

## License

MIT
