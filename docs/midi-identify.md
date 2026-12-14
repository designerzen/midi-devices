# Identifying a device from what it sends

`midi-identify.js` ranks catalogue profiles by the MIDI messages an unknown device sends. Use it when the port name is generic, such as Windows' `MIDI class`.

```js
import { createMidiIdentifier } from "midi-devices/midi-identify.js"

const identifier = createMidiIdentifier(profiles)   // profiles: parsed profile JSON
input.onmidimessage = (event) => {
	identifier.observe(event.data)
	const status = identifier.status()       // { state: "waiting" | "unknown" | "narrowing" | "identified", best, remaining }
	identifier.candidates()                  // ranked, with confidence, matched and unexplained features
	identifier.nextEvents()                  // what to press next to split the remaining candidates
}
```

How it scores:

- Each profile is reduced to features: CC numbers, notes, pitch bend, program change and channel pressure, taken from its controls, modes and `sends`.
- `sends` lists what a device emits (for example the DIGIT CMPSR's sustain CC 64), including messages no control drives. Receive-only devices such as the Volcas leave it out.
- A matching feature adds `log(profiles / profiles using it)`, so CC 102 outweighs CC 7. Repeating an event adds nothing, and order does not matter.
- A feature the profile lacks counts against it, but only if fewer than a quarter of profiles use it. Profiles routinely omit notes and sustain.
- A profile with all of its features explained edges out a larger profile that merely contains them.
- Profiles with identical features are folded into one result (`equivalent`), because MIDI alone cannot separate them.
- `confidence` is a share of the evidence across profiles, not a probability. `identified` needs 0.8 or more.
- `prior(profile)` adds a bonus from outside evidence, such as a vendor name in the port.

Limits: profiles do not record direction, so a message a device only receives still counts as one of its features. Only about 110 of the 253 profiles list controls, so the rest cannot be identified this way. Profiles without `sends` are only as good as their controls.
