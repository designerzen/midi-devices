# MIDI event monitor web component

`<midi-event-monitor>` displays **one MIDI input/device** with independent channel state. It is a dependency-free browser ES module in the `midi-devices` package. Its shadow DOM contains all styles, so it works in other applications without the catalogue CSS, Node APIs, a framework, or a bundler.

The original implementation takes visual inspiration from [ShowMIDI](https://github.com/gbevin/ShowMIDI): a dark device column, blue held notes, red released notes, amber controllers and pressure, and blue/red bipolar pitch histories. No ShowMIDI code or assets are included.

The built site includes `midi-monitor-demo.html`, a standalone example with simulated traffic and optional hardware input selection.

## Install and feed messages

```sh
npm install midi-devices
```

```html
<midi-event-monitor device-name="My synthesizer" mode="graphs" hold="5000">
</midi-event-monitor>
```

```js
import { defineMidiMonitor } from 'midi-devices/midi-monitor.js'

defineMidiMonitor() // Idempotent; the module also registers automatically in browsers.
const monitor = document.querySelector('midi-event-monitor')
monitor.receive([0x90, 60, 100]) // Channel 1, C4, velocity 100
monitor.receive([0xb0, 74, 82])  // Channel 1, CC74
monitor.receive([0xe0, 0, 64])   // Centered pitch bend, raw value 8192
monitor.receive([0x80, 60, 45])  // Release velocity 45
```

With a bundler, the package subpath resolves directly. For native browser modules, copy **both** `site/midi-monitor.js` and `site/midi-state.js` from the package into the same served directory and import `./midi-monitor.js`. The built catalogue serves those modules at its root. Importing the package's main entry point is unnecessary; that entry is a Node file store.

## Connect a MIDIInput

Request access from your own user action, then pass the selected input:

```js
connectButton.addEventListener('click', async () => {
  const access = await navigator.requestMIDIAccess()
  const input = access.inputs.values().next().value
  if (input) monitor.input = input
})

// Stop listening without closing a port another application feature may use:
monitor.input = null
```

Setting `input` clears the previous device's display and uses the input's name. The component uses `addEventListener`, preserving other consumers' handlers. Removing it from the document detaches the listener and cancels its timer; reinserting it resumes the subscription. It never requests permissions, opens/closes ports, sends MIDI, or discovers devices itself. The host owns permission errors, port selection and hotplug handling. Use either `.input` or host-driven `.receive()` for a stream to avoid feeding it twice.

## API

| Attribute/property | Meaning |
| --- | --- |
| `device-name` | Display name; rendered as text |
| `mode="graphs"` | Eight-second scrolling histories (default); `bars` shows current values |
| `format="decimal"` | Decimal (default), `hex`, or `percent` |
| `hold="5000"` | Hide values after this many milliseconds of inactivity; `0` keeps them. Held notes remain visible. Default: 5000 |
| `paused` / `.paused` | Boolean attribute/property. Freezes the display and expiry clock. Incoming messages are discarded until resumed |
| `.input` | Optional MIDIInput, or `null`; assign a different input to reset and rebind |
| `.receive(bytes, time?)` | One complete MIDI 1.0 byte array/Uint8Array. Optional monotonic timestamp uses the same time origin as `performance.now()`. Returns whether the message was accepted |
| `.clear()` | Clear all channel state and histories; keep the input subscription and settings |
| `.render()` | Synchronously refresh the display, useful after feeding a batch or when detached |

The exported `MidiEventMonitor` is the registered browser class (undefined without a browser). `defineMidiMonitor(window, 'custom-tag-name')` registers in a particular window/iframe and returns its class; repeated calls return the existing class. Server-side imports do not access the DOM or register elements. Call `defineMidiMonitor(window)` when mounting in the browser.

The header includes keyboard-accessible graph/bar selection, pause/resume and clear buttons. Graphs are decorative; numeric values and channel/note labels remain available as text. Rendering batches at 20 frames per second and histories coalesce into at most 160 samples per signal, including when values never expire. Unmounting stops timers.

## Messages and conventions

- Channels 1–16, notes C−1 through G9 (MIDI 60 is C4).
- Note-on velocity and note-off release velocity, including velocity-zero note-ons; All Sound Off and All Notes Off release held notes.
- CC, combined 14-bit HRCC after both MSB/LSB halves arrive, channel pressure, polyphonic pressure and program changes.
- Raw pitch bend 0–16383, centered at 8192, with positive/negative graph areas. Programs use raw 0–127 values.
- Timing clock (24 ticks per beat), tempo, start/continue/stop.

RPN/NRPN and MPE configuration are currently visible as their constituent CC messages; this component does not interpret zone membership or parameter names. SysEx, system-common messages, active sensing and MIDI 2.0 UMP are not visualized. The app's separate event log retains its existing message coverage. Pause discards messages, so a note released during pause may need a new release or Clear after resuming.

## Theme

Set inherited CSS custom properties on the element or its container:

```css
midi-event-monitor {
  --midi-background: #28262a;
  --midi-track: #201e22;
  --midi-text: #f4f2f5;
  --midi-muted: #aaa4af;
  --midi-divider: #646069;
  --midi-positive: #7caff0;
  --midi-negative: #d84c5d;
  --midi-controller: #ffb747;
}
```

`::part(header)`, `::part(title)` and `::part(body)` provide additional styling hooks. Layout adapts to the containing column. Use one element per input for multiple devices, including identically named inputs; each instance holds its own state. Package licensing is AGPL-3.0-only, as recorded in the package's LICENSE.
