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
- Select Neato cleaning/navigation combinations from Apple Home: Turbo or Eco with Normal or Extra Care navigation, plus Deep navigation on identified D7 models. The selection applies to the next whole-home or room cleaning run and is tracked independently for each robot during the plugin runtime.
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

The package does not need to be published to npm. It can be installed directly from GitHub using the Homebridge host's terminal.

For a public repository:

    npm install -g git+https://github.com/darian-mueller/homebridge-vacuula.git

For a private repository, configure an SSH key on the Homebridge host and add its public key to the GitHub account/repository, then run:

    npm install -g git+ssh://git@github.com/darian-mueller/homebridge-vacuula.git

Do not put a personal access token into the install URL or command: it can be retained in shell history or process logs. The Homebridge host needs Git and network access to GitHub. Restart Homebridge after installation. The repository currently remains private, so the SSH method (or a locally transferred package archive) is required until its visibility is changed.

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

The plugin refuses to start its polling loop if Matter is not enabled or the RVC device type is unavailable. The Matter clean-mode selector exposes **Turbo**, **Eco**, **Turbo - Extra Care** and **Eco - Extra Care** on supported Gen3 models. On identified D7 robots it additionally exposes **Turbo - Deep** and **Eco - Deep**. Vacuula calls Neato’s Turbo profile `NORMAL` internally, so the existing `normal` configuration value remains backward-compatible and means Turbo. Extra Care and Deep are navigation modes, passed separately as `navigationMode` values 2 and 3. Changing the mode in Apple Home selects the combination for the next cleaning run; it does not interrupt or reconfigure a run already in progress. The selected combination is kept separately for each robot while the plugin is running; after a Homebridge restart, the configured default is used again. The Deep navigation option is exposed only when the robot's model or name identifies it as a D7.

### Automatic dustbin emptying

Add an entry under **Per-robot automatic emptying** for each robot that should use the feature. Set its serial number, enable the feature, choose a cumulative cleaning-time threshold (default 60 minutes), and enter the exact name of a zone already configured in Vacuula. Zone names must resolve to exactly one enabled polygon boundary across that robot's maps.

The timer accumulates actual active cleaning time across separate runs and Homebridge restarts. It does not count pauses, docking or idle time. When the threshold is reached, the plugin waits for any active cleaning run to finish (and for an in-progress return to dock to complete) before starting the configured zone. When the zone run enters Vacuula's docking action, the plugin pauses it. When Vacuula reports the Gen3 error `dustbin_missing`, the plugin sends one `resumeCleaning` command; the robot itself prevents movement until the dustbin is present again. The timer resets only after the robot is docked following the cycle.

The **Test automatic emptying** button in the Homebridge Settings UI queues the same routine as if the time threshold had just been reached. It does not alter the accumulated cleaning-time counter. The test is per robot and is not exposed as an Apple Home control.

Vacuula's current Gen3 state schema exposes `error: "dustbin_missing"` and `alert: "dustbin_full"`; the plugin reacts specifically to the missing-bin error, not the full-bin alert. The zone is started with the existing `startCleaning` map/boundary command. Continuing after the pause uses Vacuula's `resumeCleaning` command rather than starting a new cleaning job.

## Network security

Vacuula's standard API routes do not provide authentication. Keep port 8050 on the trusted LAN: do not port-forward it, expose it through a public reverse proxy, or make it Internet-accessible. Restrict access to trusted devices where practical.

## Tests and compatibility

npm test runs Node's built-in test runner. It checks syntax at import time and tests payload normalization, single- and multi-robot discovery, state mapping, battery mapping and stable Matter IDs. CI runs the tests on Node.js 22 and 24.

Automated tests do not replace an end-to-end test with a live Neato D7, Vacuula server and Apple Home controller. The plugin is a development release until that real-device test is completed. Homebridge Matter is an uncertified implementation; Apple Home may show an uncertified-device warning or limit features.

## License

MIT
