import { MidiState, noteName, formatValue } from "./midi-state.js"

const styles = `
:host { display:block; min-width:0; color:var(--midi-text,#f4f2f5); background:var(--midi-background,#28262a); font:600 14px/1.45 ui-monospace,SFMono-Regular,Consolas,monospace; border-radius:10px; overflow:hidden; }
:host([hidden]) { display:none }
* { box-sizing:border-box }
header { display:flex; align-items:center; flex-wrap:wrap; gap:.6rem; padding:1rem; border-bottom:1px solid var(--midi-divider,#48454c) }
h2 { font:inherit; font-size:1.05em; margin:0; flex:1; overflow-wrap:anywhere }
.tools { display:flex; gap:.4rem; flex-wrap:wrap }
button,select { font:inherit; color:inherit; background:var(--midi-track,#201e22); border:1px solid var(--midi-divider,#48454c); border-radius:4px; padding:.3rem .5rem }
button { cursor:pointer } :focus-visible { outline:2px solid var(--midi-positive,#7caff0); outline-offset:3px }
.body { padding:1rem; } .empty,.clock { color:var(--midi-muted,#aaa4af); font-size:.9em } .clock:empty { display:none }
section { margin:0 0 1.8rem } section:last-child { margin-bottom:0 }
h3 { font:inherit; margin:0 0 1rem; padding-bottom:.35rem; border-bottom:1px solid var(--midi-divider,#646069) }
.columns { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:1rem }
.wide { margin:0 0 1rem 25% }
.note { display:grid; grid-template-columns:4ch minmax(0,1fr); gap:.6rem; margin-bottom:.65rem; color:var(--midi-positive,#7caff0) }
.note.off { color:var(--midi-negative,#d84c5d) }
.note-values { color:var(--midi-text,#f4f2f5) }
.metric { color:var(--midi-controller,#ffb747); margin-bottom:.7rem; min-width:0 }
.metric.pitch { color:var(--midi-positive,#7caff0) }
.caption { display:flex; justify-content:space-between; gap:.5rem } output { color:var(--midi-text,#f4f2f5); font-style:italic }
.label { color:var(--midi-muted,#aaa4af) }
.velocity { height:2px; background:var(--midi-track,#201e22); margin:.1rem 0 .35rem }
.velocity i { display:block; height:100%; background:var(--midi-positive,#7caff0) }
.release i { background:var(--midi-negative,#d84c5d) }
svg { display:block; width:100%; height:48px; background:var(--midi-track,#201e22) }
.wide svg { height:80px } .positive { fill:var(--midi-positive,#7caff0) } .negative { fill:var(--midi-negative,#d84c5d) }
.axis { stroke:var(--midi-muted,#aaa4af); stroke-width:.5 }
@media(prefers-reduced-motion:reduce) { * { scroll-behavior:auto } }
`

/** Create the class in a particular Window (also useful for iframe/test registries). */
export function createMidiEventMonitorClass(Base) {
	return class MidiEventMonitor extends Base {
		static observedAttributes = ["device-name", "mode", "format", "hold", "paused", "hidden"]
		constructor() {
			super()
			this._state = new MidiState()
			this._history = new Map()
			this._input = null
			this._timer = null
			this._listener = event => this.receive(event.data)
			const root = this.attachShadow({ mode: "open" })
			root.innerHTML = `<style>${styles}</style><header part="header"><h2 part="title"></h2><div class="tools"><select aria-label="Visualization"><option value="graphs">Graphs</option><option value="bars">Bars</option></select><button type="button" class="pause" aria-pressed="false">Pause</button><button type="button" class="clear">Clear</button></div></header><div class="body" part="body"><div class="clock"></div><div class="channels"></div></div>`
			root.querySelector("select").addEventListener("change", event => this.setAttribute("mode", event.target.value))
			root.querySelector(".pause").addEventListener("click", () => { this.paused = !this.paused })
			root.querySelector(".clear").addEventListener("click", () => this.clear())
		}
		connectedCallback() { this._attach(); this.render(); this._schedule() }
		disconnectedCallback() { this._detach(); this._stop() }
		attributeChangedCallback(name, old, value) {
			if (old === value) return
			if (name === "paused" && value !== null) this._pausedAt = this._now()
			if (name === "paused" && value === null && this._pausedAt !== undefined) {
				// Freeze both the graph time axis and inactivity timeout while paused.
				const delta = this._now() - this._pausedAt
				for (const port of this._state.ports.values()) {
					port.time += delta; port.clock.time += delta
					port.clock.ticks = port.clock.ticks.map(time => time + delta)
					for (const ch of port.channels.values()) {
						ch.time += delta
						for (const item of [...ch.notes.values(), ...ch.controllers.values(), ch.pitchBend, ch.pressure, ch.program]) if (item) item.time += delta
					}
				}
				for (const samples of this._history.values()) for (const sample of samples) sample.time += delta
				this._pausedAt = undefined
			}
			this._stop(); this.render(); this._schedule()
		}
		get input() { return this._input }
		set input(value) {
			if (value === this._input) return
			this._detach(); this._input = value ?? null; this.clear()
			if (value?.name) this.setAttribute("device-name", value.name)
			this._attach()
		}
		get paused() { return this.hasAttribute("paused") }
		set paused(value) { this.toggleAttribute("paused", Boolean(value)) }
		get mode() { return this.getAttribute("mode") === "bars" ? "bars" : "graphs" }
		set mode(value) { this.setAttribute("mode", value) }
		_now() { return this.ownerDocument.defaultView.performance.now() }
		_attach() { if (this.isConnected) this._input?.addEventListener("midimessage", this._listener) }
		_detach() { this._input?.removeEventListener("midimessage", this._listener) }
		_stop() { if (this._timer !== null) this.ownerDocument.defaultView.clearTimeout(this._timer); this._timer = null }
		_schedule() {
			if (!this.isConnected || this.hidden || this.paused || this._timer !== null || !this._state.ports.size) return
			this._timer = this.ownerDocument.defaultView.setTimeout(() => { this._timer = null; this.render(); this._schedule() }, 50)
		}
		/** Feed one complete MIDI 1.0 message. Returns false when paused/invalid/unsupported. */
		receive(data, time = this._now()) {
			if (this.paused || !Number.isFinite(time) || !data || !Number.isInteger(data.length) || !data.length) return false
			const bytes = Array.from(data)
			const [status, a, b] = bytes, type = status & 0xf0
			if (!bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255) || status < 0x80) return false
			if (status < 0xf0 && (bytes.length !== (type === 0xc0 || type === 0xd0 ? 2 : 3) || bytes.slice(1).some(byte => byte > 127))) return false
			if (status >= 0xf0 && (![0xf8, 0xfa, 0xfb, 0xfc].includes(status) || bytes.length !== 1)) return false
			if (!this._state.receive("device", this.getAttribute("device-name") || "MIDI device", bytes, time)) return false
			let key, value
			if (type === 0xb0) { key = `cc:${a}`; value = b }
			if (type === 0xe0) { key = "pb"; value = a | b << 7 }
			if (type === 0xd0) { key = "cp"; value = a }
			if (type === 0xa0) { key = `pp:${a}`; value = b }
			if (key) {
				key = `${(status & 15) + 1}:${key}`
				this._record(key, value, time)
			}
			// Display a 14-bit controller only after both halves were actually received.
			if (type === 0xb0 && a < 64) {
				const ch = this._state.ports.get("device").channels.get((status & 15) + 1)
				const number = a % 32, msb = ch.controllers.get(number), lsb = ch.controllers.get(number + 32)
				if (msb && lsb) {
					const pairKey = `${(status & 15) + 1}:hrcc:${number}`
					this._record(pairKey, msb.value * 128 + lsb.value, time)
				}
			}
			this._schedule()
			return true
		}
		_record(key, value, time) {
			const samples = this._history.get(key) ?? []
			// Coalesce a fast stream into 50 ms buckets: eight seconds remain visible.
			if (samples.length && Math.floor(samples.at(-1).time / 50) === Math.floor(time / 50)) samples[samples.length - 1] = { time, value }
			else samples.push({ time, value })
			if (samples.length > 160) samples.shift()
			this._history.set(key, samples)
		}
		clear() { this._state.clear(); this._history.clear(); this._stop(); this.render() }
		_node(tag, text, className) {
			const node = this.ownerDocument.createElement(tag)
			if (text !== undefined) node.textContent = text
			if (className) node.className = className
			return node
		}
		_value(value, max = 127) { return formatValue(value, this.getAttribute("format"), max) }
		_graph(key, value, max, now, centered) {
			const ns = "http://www.w3.org/2000/svg", svg = this.ownerDocument.createElementNS(ns, "svg")
			svg.setAttribute("viewBox", "0 0 160 48"); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("aria-hidden", "true")
			const samples = this._history.get(key) ?? []
			const baseline = centered ? 24 : 48
			let positive = "", negative = ""
			if (this.mode === "bars") {
				const rect = this.ownerDocument.createElementNS(ns, "rect")
				const v = centered ? (value - 8192) / (value < 8192 ? 8192 : 8191) : value / max
				rect.setAttribute("x", String(centered ? 80 + Math.min(0, v) * 80 : 0))
				rect.setAttribute("width", String(Math.abs(v) * (centered ? 80 : 160)))
				rect.setAttribute("y", "22"); rect.setAttribute("height", "4"); rect.setAttribute("fill", "currentColor")
				if (centered) rect.setAttribute("class", v < 0 ? "negative" : "positive")
				svg.append(rect)
				return svg
			}
			for (let i = 0; i < 80; i++) {
				const t = now - 8000 + i * 100
				const sample = samples.findLast(sample => sample.time <= t + 100)
				if (!sample) continue
				const v = centered ? (sample.value - 8192) / (sample.value < 8192 ? 8192 : 8191) : sample.value / max
				const y = baseline - v * baseline
				const path = `M${i * 2} ${baseline}V${y.toFixed(2)}h2V${baseline}Z`
				if (centered && v < 0) negative += path; else positive += path
			}
			for (const [d, className] of [[positive, centered ? "positive" : ""], [negative, "negative"]]) {
				const path = this.ownerDocument.createElementNS(ns, "path")
				path.setAttribute("d", d); path.setAttribute("fill", "currentColor"); path.setAttribute("class", className); svg.append(path)
			}
			if (centered) {
				const axis = this.ownerDocument.createElementNS(ns, "path")
				axis.setAttribute("d", "M0 24H160"); axis.setAttribute("class", "axis"); svg.append(axis)
			}
			return svg
		}
		_metric(label, value, key, now, max = 127, centered = false) {
			const row = this._node("div", undefined, `metric${centered ? " pitch wide" : ""}`)
			const caption = this._node("div", undefined, "caption")
			caption.append(this._node("span", label), this._node("output", this._value(value, max)))
			row.append(caption, this._graph(key, value, max, now, centered)); return row
		}
		render() {
			const root = this.shadowRoot, now = this.paused ? (this._pausedAt ?? this._now()) : this._now()
			const hold = Number(this.getAttribute("hold") ?? 5000)
			if (!this.paused) this._state.expire(now, Number.isFinite(hold) && hold >= 0 ? hold : 5000)
			const port = this._state.ports.get("device")
			// Prune histories when the corresponding channel/value expires.
			for (const key of this._history.keys()) {
				const [channel, kind, number] = key.split(":"), ch = port?.channels.get(Number(channel))
				if (!ch || (kind === "cc" && !ch.controllers.has(Number(number))) || (kind === "hrcc" && (!ch.controllers.has(Number(number)) || !ch.controllers.has(Number(number) + 32))) || (kind === "pp" && !ch.notes.has(Number(number))) || (kind === "pb" && !ch.pitchBend) || (kind === "cp" && !ch.pressure)) this._history.delete(key)
			}
			root.querySelector("h2").textContent = this.getAttribute("device-name") || "MIDI device"
			root.querySelector("select").value = this.mode
			const pause = root.querySelector(".pause")
			pause.textContent = this.paused ? "Resume" : "Pause"; pause.setAttribute("aria-pressed", String(this.paused))
			const clock = port?.clock
			root.querySelector(".clock").textContent = clock ? [clock.running === undefined ? "" : clock.running ? "▶ Playing" : "■ Stopped", Number.isFinite(clock.bpm) ? `${clock.bpm.toFixed(1)} BPM` : ""].filter(Boolean).join(" · ") : ""
			const channels = []
			for (const [number, ch] of [...(port?.channels ?? [])].reverse()) {
				const section = this._node("section"), heading = this._node("h3", `CH ${number}`)
				heading.setAttribute("aria-label", `Channel ${number}`); section.append(heading)
				if (ch.pitchBend) section.append(this._metric("PB", ch.pitchBend.value, `${number}:pb`, now, 16383, true))
				const columns = this._node("div", undefined, "columns"), notes = this._node("div"), controls = this._node("div")
				for (const note of [...ch.notes.values()].sort((a, b) => a.number - b.number)) {
					const row = this._node("div", undefined, `note${note.on ? "" : " off"}`), values = this._node("div", undefined, "note-values")
					row.append(this._node("span", noteName(note.number)), values)
					for (const [label, value] of [["ON", note.velocity], ["OFF", note.on ? undefined : note.release ?? 0]]) {
						if (value === undefined) continue
						const caption = this._node("div", undefined, "caption"), track = this._node("div", undefined, `velocity${label === "OFF" ? " release" : ""}`), fill = this._node("i")
						caption.append(this._node("span", label, "label"), this._node("output", this._value(value)))
						fill.style.width = `${value / 127 * 100}%`; track.append(fill); values.append(caption, track)
					}
					if (note.pressure !== undefined) values.append(this._metric("PP", note.pressure, `${number}:pp:${note.number}`, now))
					notes.append(row)
				}
				if (ch.program) controls.append(this._node("div", `PRGM ${this._value(ch.program.value)}`, "metric"))
				if (ch.pressure) controls.append(this._metric("CP", ch.pressure.value, `${number}:cp`, now))
				for (let cc = 0; cc < 32; cc++) {
					const msb = ch.controllers.get(cc), lsb = ch.controllers.get(cc + 32)
					if (msb && lsb) controls.append(this._metric(`HRCC ${cc}`, msb.value * 128 + lsb.value, `${number}:hrcc:${cc}`, now, 16383))
				}
				for (const cc of [...ch.controllers.values()].sort((a, b) => a.number - b.number)) controls.append(this._metric(`CC ${cc.number}`, cc.value, `${number}:cc:${cc.number}`, now))
				columns.append(notes, controls); section.append(columns); channels.push(section)
			}
			root.querySelector(".channels").replaceChildren(...channels.length ? channels : [this._node("p", "Play a note or move a controller.", "empty")])
		}
	}
}

/** Register once per Window; importing this module never requests MIDI permission. */
export function defineMidiMonitor(target = globalThis, name = "midi-event-monitor") {
	if (!target.customElements || !target.HTMLElement) return undefined
	const existing = target.customElements.get(name)
	if (existing) return existing
	const Component = createMidiEventMonitorClass(target.HTMLElement)
	target.customElements.define(name, Component)
	return Component
}

export const MidiEventMonitor = defineMidiMonitor()
