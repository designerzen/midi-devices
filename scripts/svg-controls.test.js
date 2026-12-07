import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { Window } from "happy-dom"
import { createSvgControls } from "../site/svg-controls.js"
import { resolveObjectURL } from "node:buffer"

const profile = JSON.parse(readFileSync(new URL("../devices/korg/volca-bass/korg-volca-bass.json", import.meta.url)))
const drawing = readFileSync(new URL("../devices/korg/volca-bass/panel.svg", import.meta.url), "utf8")
const keyboard = profile.surface.elements.find(part => part.message?.type === "note")
const knob = profile.surface.elements.find(part => part.control === "lfo-rate-knob")
const unbound = profile.surface.elements.find(part => part.kind === "button" && !part.message && !part.control)
const next = () => new Promise(resolve => setImmediate(resolve))

function environment(t) {
	const window = new Window({ url: "https://example.test/midi-devices/", settings: { disableCSSFileLoading: true, disableJavaScriptEvaluation: true } })
	const originals = new Map()
	window.testCleanups = []
	for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, DOMParser: window.DOMParser, isSecureContext: true, matchMedia: () => ({ matches: true }) })) {
		originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
		Object.defineProperty(globalThis, key, { configurable: true, value })
	}
	originals.set("fetch", Object.getOwnPropertyDescriptor(globalThis, "fetch"))
	globalThis.fetch = async () => ({ ok: true, text: async () => drawing })
	t.after(async () => {
		for (const cleanup of window.testCleanups) cleanup()
		await window.happyDOM.close()
		for (const [key, descriptor] of originals) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]
	})
	return window
}

async function fixture(t, { inputOnly = false, learned = new Map() } = {}) {
	const window = environment(t)
	const output = { id: "out", state: "connected", sent: [], send(packet) { this.sent.push(packet) } }
	const ports = [{ direction: "Input", port: { id: "in" } }, ...inputOnly ? [] : [{ direction: "Output", port: output }]]
	const surface = createSvgControls({ profile, url: "https://example.test/panel.svg", ports, learned })
	window.document.body.append(surface.element)
	window.testCleanups.push(() => surface.dispose())
	await surface.ready
	const root = surface.element.querySelector(".svg-control-host").shadowRoot
	const node = part => root.querySelector(`[data-live="${part.id}"]`)
	const key = (target, type, value) => target.dispatchEvent(new window.KeyboardEvent(type, { key: value, bubbles: true, cancelable: true }))
	const pointer = (target, type, options = {}) => {
		target.setPointerCapture ??= () => {}
		target.dispatchEvent(new window.PointerEvent(type, { button: 0, pointerId: 1, clientX: 20, clientY: 100, bubbles: true, cancelable: true, ...options }))
	}
	return { window, surface, output, root, node, key, pointer }
}

test("real SVG hit areas send MIDI by keyboard, highlight incoming notes/CCs and keep original IDs", async t => {
	const { surface, output, root, node, key } = await fixture(t)
	assert.ok(root.querySelector(`[id="korg-volca-bass-panel--surface--${keyboard.id}"]`))
	key(node(keyboard), "keydown", " "); key(node(keyboard), "keyup", " ")
	assert.deepEqual(output.sent, [[0x90, keyboard.message.number, 127], [0x80, keyboard.message.number, 0]])
	surface.receive([0x90, keyboard.message.number, 88])
	assert.equal(node(keyboard).dataset.active, "true")
	assert.equal(node(keyboard).dataset.source, "received")
	surface.receive([0x90, keyboard.message.number, 0])
	assert.equal(node(keyboard).dataset.active, "false")
	surface.receive([0xb0, 41, 96])
	assert.equal(node(knob).getAttribute("aria-valuenow"), "96")
	assert.equal(node(knob).querySelector(".live-value").textContent, "96")
	key(node(knob), "keydown", "ArrowUp")
	assert.deepEqual(output.sent.at(-1), [0xb0, 41, 97])
	assert.equal(output.sent.length, 3)
})

test("pointer dragging controls CCs and cancel/blur/dispose release held notes", async t => {
	const { window, surface, output, node, pointer, key } = await fixture(t)
	pointer(node(knob), "pointerdown")
	pointer(node(knob), "pointermove", { clientY: 20 })
	pointer(node(knob), "pointerup")
	assert.deepEqual(output.sent.at(-1), [0xb0, 41, 64])
	pointer(node(keyboard), "pointerdown"); pointer(node(keyboard), "pointercancel")
	assert.deepEqual(output.sent.at(-1), [0x80, keyboard.message.number, 0])
	key(node(keyboard), "keydown", "Enter"); window.dispatchEvent(new window.Event("blur"))
	assert.deepEqual(output.sent.at(-1), [0x80, keyboard.message.number, 0])
	key(node(keyboard), "keydown", "Enter"); surface.dispose()
	assert.deepEqual(output.sent.at(-1), [0x80, keyboard.message.number, 0])
})

test("learning an unbound button uses actual hardware channel and remains scoped to the card", async t => {
	const learned = new Map()
	const { surface, output, node, key, window } = await fixture(t, { learned })
	surface.element.querySelector('[data-action="start-learning"]').click()
	key(node(unbound), "keydown", "Enter")
	surface.receive([0xf8])
	assert.equal(learned.size, 0)
	surface.receive([0x95, 70, 100])
	assert.equal(node(unbound).hasAttribute("data-holding"), true)
	surface.receive([0x85, 70, 0])
	assert.deepEqual(learned.get(unbound.id), [{ type: "note", number: 70, channel: 6 }])
	surface.element.querySelector('[data-action="stop-learning"]').click()
	surface.receive([0x95, 70, 100])
	assert.equal(node(unbound).dataset.active, "true")
	assert.deepEqual(output.sent, [])
	key(node(unbound), "keydown", " "); key(node(unbound), "keyup", " ")
	assert.deepEqual(output.sent, [[0x95, 70, 127], [0x85, 70, 0]])
	const channels = surface.element.querySelectorAll("select")
	key(node(keyboard), "keydown", " ")
	channels[1].value = "3"; channels[1].dispatchEvent(new window.Event("change"))
	assert.deepEqual(output.sent.at(-1), [0x80, keyboard.message.number, 0])
	key(node(keyboard), "keydown", " "); key(node(keyboard), "keyup", " ")
	assert.deepEqual(output.sent.at(-2), [0x92, keyboard.message.number, 127])
})

test("input-only surfaces reflect hardware without sending", async t => {
	const { surface, node, key, output } = await fixture(t, { inputOnly: true })
	key(node(keyboard), "keydown", " ")
	assert.deepEqual(output.sent, [])
	surface.receive([0x90, keyboard.message.number, 30])
	assert.equal(node(keyboard).dataset.active, "true")
	assert.equal(node(keyboard).getAttribute("aria-disabled"), "true")
})

test("guided Arcana learning advances automatically on release, saves chords and restores GUI feedback", async t => {
	const window = environment(t)
	const arcana = JSON.parse(readFileSync(new URL("../devices/arcana/strum/arcana-strum.json", import.meta.url)))
	const svg = readFileSync(new URL("../devices/arcana/strum/panel.svg", import.meta.url), "utf8")
	globalThis.fetch = async () => ({ ok: true, text: async () => svg })
	const input = { id: "arcana-guided", name: "ArcanaStrum" }, output = { id: "arcana-out", state: "connected", sent: [], send(bytes) { this.sent.push(bytes) } }
	const ports = [{ direction: "Input", port: input }, { direction: "Output", port: output }]
	const options = { profile: arcana, url: "https://example.test/arcana-learning.svg", ports }
	const surface = createSvgControls(options)
	window.testCleanups.push(() => surface.dispose())
	window.document.body.append(surface.element); await surface.ready
	const action = name => surface.element.querySelector(`[data-action="${name}"]`)
	const badge = surface.element.querySelector(".learning-step-badge")
	const heading = surface.element.querySelector(".learning-banner h3")
	const status = surface.element.querySelector(".control-status")
	const root = surface.element.querySelector(".svg-control-host").shadowRoot
	const first = root.querySelector('[data-live="strum-key-1"]')
	const second = root.querySelector('[data-live="strum-key-2"]')
	action("start-learning").click()
	assert.equal(badge.textContent, "1 / 14")
	assert.match(heading.textContent, /Press Playing key 1/)
	assert.equal(first.hasAttribute("data-learning-target"), true)
	// Ignore messages from other MIDI inputs.
	surface.receive([0x91, 41, 90], { id: "other-input" })
	surface.receive([0x81, 41, 0], { id: "other-input" })
	assert.equal(badge.textContent, "1 / 14")
	// Press two chord notes: target shows holding state and does not advance yet.
	surface.receive([0x91, 48, 90], input); surface.receive([0x91, 52, 100], input)
	assert.equal(first.hasAttribute("data-holding"), true)
	assert.equal(badge.textContent, "1 / 14")
	// Clicking or pressing keys on the SVG during guided learning never echoes MIDI.
	first.dispatchEvent(new window.KeyboardEvent("keydown", { key: " " }))
	assert.deepEqual(output.sent, [])
	// First note release keeps holding; final release automatically advances to Control 2.
	surface.receive([0x91, 48, 90], input); surface.receive([0x91, 52, 100], input)
	surface.receive([0x81, 48, 0], input)
	assert.equal(badge.textContent, "1 / 14")
	surface.receive([0x81, 52, 0], input)
	assert.equal(badge.textContent, "2 / 14")
	assert.match(heading.textContent, /Press Playing key 2/)
	assert.equal(first.hasAttribute("data-learning-target"), false)
	assert.equal(first.dataset.learned, "true")
	assert.equal(second.hasAttribute("data-learning-target"), true)
	// Back returns to step 1; clicking step 2 on the SVG jumps right back to step 2.
	action("back-learning").click()
	assert.equal(badge.textContent, "1 / 14")
	second.dispatchEvent(new window.PointerEvent("pointerdown", { button: 0, pointerId: 1, bubbles: true, cancelable: true }))
	assert.equal(badge.textContent, "2 / 14")
	for (let index = 1; index < 14; index++) action("skip-learning").click()
	assert.match(status.textContent, /Learning complete: 1 mapped, 13 skipped/)
	surface.receive([0x91, 48, 90], input); surface.receive([0x91, 52, 100], input)
	surface.receive([0x81, 48, 0], input)
	assert.equal(first.dataset.active, "true")
	surface.receive([0x81, 52, 0], input)
	assert.equal(first.dataset.active, "false")
	assert.deepEqual(output.sent, [])
	const downloads = []
	window.HTMLAnchorElement.prototype.click = function () { downloads.push({ name: this.download, data: resolveObjectURL(this.href) }) }
	action("export-profile").click(); action("export-observations").click()
	const exported = JSON.parse(await downloads[0].data.text()), report = JSON.parse(await downloads[1].data.text())
	assert.equal(downloads[0].name, "arcana-strum.json")
	assert.equal(exported.controls.find(control => control.id === "learned-strum-key-1").messages.length, 2)
	assert.equal(report.observations.length, 14)
	assert.equal(report.observations[0].samples.length, 4)
	assert.equal(report.observations[0].input.id, input.id)
	surface.dispose()
	const restored = createSvgControls(options)
	window.testCleanups.push(() => restored.dispose()); await restored.ready
	const restoredNode = restored.element.querySelector(".svg-control-host").shadowRoot.querySelector('[data-live="strum-key-1"]')
	restored.receive([0x91, 48, 100], input)
	assert.equal(restoredNode.dataset.active, "true")
	restored.receive([0x81, 48, 0], input)
	assert.equal(restoredNode.dataset.active, "false")
	// Clear saved resets learned mappings.
	restored.element.querySelector('[data-action="clear-learning"]').click()
	assert.equal(restoredNode.dataset.learned, "false")
	assert.deepEqual(output.sent, [])
})

test("a failed output reports the error and does not display a successful press", async t => {
	const { surface, node, key, output } = await fixture(t)
	output.send = () => { throw new Error("Port unavailable") }
	key(node(keyboard), "keydown", " ")
	assert.match(surface.element.querySelector(".control-status").textContent, /MIDI send failed: Port unavailable/)
	assert.notEqual(node(keyboard).dataset.active, "true")
})

test("messages arriving while the SVG loads retain final state and all-notes-off ordering", async t => {
	const window = environment(t)
	let finish
	globalThis.fetch = () => new Promise(resolve => { finish = () => resolve({ ok: true, text: async () => drawing }) })
	const surface = createSvgControls({ profile, url: "https://example.test/delayed.svg", ports: [] })
	window.testCleanups.push(() => surface.dispose())
	surface.receive([0x90, keyboard.message.number, 100])
	surface.receive([0xb0, 123, 0])
	surface.receive([0x90, keyboard.message.number, 80])
	finish(); await surface.ready
	const node = surface.element.querySelector(".svg-control-host").shadowRoot.querySelector(`[data-live="${keyboard.id}"]`)
	assert.equal(node.dataset.active, "true")
	assert.equal(node.dataset.value, "80")
})

test("manufacturer pages detect devices from the full catalogue", async t => {
	const window = environment(t)
	const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8")
	window.document.write(html.replace(/<script type="module">[\s\S]*?<\/script>/, ""))
	window.document.body.dataset.manufacturer = "korg"
	window.HTMLElement.prototype.scrollIntoView = () => {}
	const other = JSON.parse(readFileSync(new URL("../devices/arturia/keystep-37/arturia-keystep-37.json", import.meta.url)))
	const company = JSON.parse(readFileSync(new URL("../devices/korg/manufacturer.json", import.meta.url)))
	const input = Object.assign(new window.EventTarget(), { id: "opaque", type: "input", name: "MIDIIN2 (KeyStep 37)", manufacturer: "Arturia", state: "connected", connection: "closed", open: async () => {}, close: async () => {} })
	window.navigator.requestMIDIAccess = async () => ({ inputs: new Map([[input.id, input]]), outputs: new Map(), sysexEnabled: false })
	globalThis.fetch = async url => {
		const pathname = new URL(url).pathname
		const data = pathname.endsWith("/index.json") ? [{ id: profile.id, path: "korg/volca-bass" }, { id: other.id, path: "arturia/keystep-37" }]
			: pathname.endsWith("/manufacturers.json") ? [{ id: "korg", name: "Korg" }, { id: "arturia", name: "Arturia" }]
			: pathname.endsWith("/manufacturer.json") ? company : pathname.includes("keystep-37") ? other : profile
		return { ok: true, json: async () => data, text: async () => drawing }
	}
	const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/from "\.\/([\w-]+)\.js\?v=__BUILD_COMMIT__"/g, (_, name) => `from "${new URL(`../site/${name}.js`, import.meta.url).href}"`)
	await import(`data:text/javascript;base64,${Buffer.from(script + "\n// manufacturer matching regression").toString("base64")}`)
	assert.equal(window.document.querySelectorAll("#catalog article").length, 1)
	assert.match(window.document.querySelector("#catalog").textContent, /volca bass/i)
	const detect = window.document.getElementById("detect-midi")
	await detect.onclick()
	assert.match(window.document.querySelector("#connected-devices h2").textContent, /KeyStep 37/)
	assert.equal(window.document.querySelector("#connected-devices .profile-picker select").options.length, 3)
	await detect.onclick()
})

test("the page toggles continuous MIDI detection, handles hotplug and isolates identical devices", async t => {
	const window = environment(t)
	const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8")
	window.document.write(html.replace(/<script type="module">[\s\S]*?<\/script>/, ""))
	window.HTMLElement.prototype.scrollIntoView = () => {}
	const access = { inputs: new Map(), outputs: new Map(), sysexEnabled: false }
	const port = (id, type) => {
		const value = new window.EventTarget()
		Object.assign(value, { id, type, name: "volca bass", manufacturer: "Korg", state: "connected", connection: "closed", sent: [] })
		value.open = async () => { value.connection = "open"; queueMicrotask(() => access.onstatechange?.({ port: value })) }
		value.close = async () => { value.connection = "closed"; value.closes = (value.closes ?? 0) + 1; queueMicrotask(() => access.onstatechange?.({ port: value })) }
		value.send = packet => { value.sent.push(packet); if (value.connection !== "open") void value.open() }
		return value
	}
	const inputs = [port("in-1", "input"), port("in-2", "input")]
	const outputs = [port("out-1", "output"), port("out-2", "output")]
	let requests = 0
	window.navigator.requestMIDIAccess = async () => { requests++; return access }
	globalThis.fetch = async url => {
		const pathname = new URL(url).pathname
		const data = pathname.endsWith("/index.json") ? [{ id: profile.id, path: "korg/volca-bass" }] : pathname.endsWith("/manufacturers.json") ? [{ id: "korg", name: "Korg" }] : profile
		return { ok: true, json: async () => data, text: async () => drawing }
	}
	const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/from "\.\/([\w-]+)\.js\?v=__BUILD_COMMIT__"/g, (_, name) => `from "${new URL(`../site/${name}.js`, import.meta.url).href}"`)
	await import(`data:text/javascript;base64,${Buffer.from(script).toString("base64")}`)
	assert.equal(window.document.querySelectorAll("#catalog article").length, 1)
	const detect = window.document.getElementById("detect-midi")
	assert.equal(detect.getAttribute("aria-pressed"), "false")
	await detect.onclick()
	assert.equal(detect.getAttribute("aria-pressed"), "true")
	assert.equal(window.document.getElementById("connected-empty").hidden, false)
	assert.match(window.document.getElementById("midi-status").textContent, /Detection is on/)
	// Devices connected after activation are detected without pressing the button again.
	for (const value of inputs) access.inputs.set(value.id, value)
	for (const value of outputs) access.outputs.set(value.id, value)
	access.onstatechange({ port: inputs[0] })
	for (let attempt = 0; attempt < 30 && !window.document.querySelector(".svg-control-host")?.shadowRoot.querySelector("[data-live]"); attempt++) await next()
	const cards = [...window.document.querySelectorAll("#connected-devices article")]
	assert.equal(cards.length, 2)
	const nodes = cards.map(card => card.querySelector(".svg-control-host").shadowRoot.querySelector(`[data-live="${keyboard.id}"]`))
	const emit = (input, data) => { const event = new window.Event("midimessage"); event.data = data; input.dispatchEvent(event) }
	emit(inputs[0], [0x90, keyboard.message.number, 90])
	assert.equal(nodes[0].dataset.active, "true"); assert.notEqual(nodes[1].dataset.active, "true")
	await new Promise(resolve => setTimeout(resolve, 80))
	const stateView = window.document.getElementById("midi-state")
	assert.equal(stateView.hidden, false)
	const monitors = [...stateView.querySelectorAll("midi-event-monitor")]
	assert.equal(monitors.length, 1)
	assert.match(monitors[0].shadowRoot.textContent, /CH 1/)
	monitors[0].mode = "bars"
	assert.equal(window.document.getElementById("events-table").hidden, false)
	assert.equal(window.document.getElementById("events-table").open, false)
	const view = window.document.getElementById("monitor-view")
	view.value = "log"; view.dispatchEvent(new window.Event("change"))
	assert.equal(stateView.hidden, true)
	assert.equal(monitors[0].mode, "bars")
	assert.equal(window.document.getElementById("events-table").hidden, false)
	assert.deepEqual(outputs.map(value => value.sent), [[], []])
	// Copy retains the full sequence even when only the latest 200 rows are rendered.
	for (let index = 0; index < 205; index++) emit(inputs[1], [0xb0, 74, index % 128])
	view.value = "state"; view.dispatchEvent(new window.Event("change"))
	const copyEvents = window.document.getElementById("copy-events")
	let copied
	window.navigator.clipboard.writeText = async text => { copied = text }
	copyEvents.click(); await next()
	const lines = copied.split("\n")
	assert.equal(lines.length, 207)
	assert.equal(lines[0], "Time (UTC)\tFrom\tMessage\tRaw bytes (hex)")
	assert.match(lines[1], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\tvolca bass\t/)
	assert.ok(lines[1].endsWith(`90 ${keyboard.message.number.toString(16).padStart(2, "0").toUpperCase()} 5A`))
	assert.ok(lines[2].endsWith("B0 4A 00"))
	assert.ok(lines.at(-1).endsWith("B0 4A 4C"))
	assert.match(window.document.getElementById("event-copy-status").textContent, /Copied 206 events/)
	// Per-device event log isolates each device's events and copies with one click.
	assert.equal(cards[0].querySelector(".device-event-log summary").textContent, "Event log (1)")
	assert.equal(cards[1].querySelector(".device-event-log summary").textContent, "Event log (205)")
	let deviceCopied
	window.navigator.clipboard.writeText = async text => { deviceCopied = text }
	cards[0].querySelector('[data-action="copy-device-events"]').click(); await next()
	assert.equal(deviceCopied.split("\n").length, 2)
	assert.ok(deviceCopied.split("\n")[1].endsWith(`90 ${keyboard.message.number.toString(16).padStart(2, "0").toUpperCase()} 5A`))
	cards[0].querySelector('[data-action="clear-device-events"]').click()
	assert.equal(cards[0].querySelector(".device-event-log summary").textContent, "Event log (0)")
	assert.equal(cards[1].querySelector(".device-event-log summary").textContent, "Event log (205)")
	window.navigator.clipboard.writeText = async text => { copied = text }
	view.value = "log"; view.dispatchEvent(new window.Event("change"))
	assert.equal(window.document.querySelectorAll("#midi-events tr").length, 200)
	assert.equal(window.document.querySelector("#midi-events tr td:last-child").textContent, "B0 4A 4C")
	window.navigator.clipboard.writeText = async () => { throw new Error("Clipboard denied") }
	copyEvents.click(); await next()
	const manualCopy = window.document.getElementById("event-log-copy")
	assert.equal(manualCopy.hidden, false)
	assert.equal(manualCopy.value.split("\n").length, 206)
	assert.equal(manualCopy.selectionEnd, manualCopy.value.length)
	window.document.getElementById("clear-events").click()
	assert.equal(copyEvents.disabled, true)
	assert.equal(manualCopy.hidden, true)
	assert.equal(manualCopy.value, "")
	assert.equal(window.document.getElementById("event-copy-status").hidden, true)
	nodes[0].dispatchEvent(new window.KeyboardEvent("keydown", { key: " " }))
	await next()
	assert.equal(window.document.querySelector("#connected-devices article"), cards[0])
	assert.deepEqual(outputs[0].sent, [[0x90, keyboard.message.number, 127]])
	assert.deepEqual(outputs[1].sent, [])
	inputs[0].state = "disconnected"; access.onstatechange({ port: inputs[0] })
	assert.deepEqual(outputs[0].sent.at(-1), [0x80, keyboard.message.number, 0])
	assert.equal(requests, 1)
	await detect.onclick()
	assert.equal(detect.getAttribute("aria-pressed"), "false")
	assert.equal(access.onstatechange, null)
	assert.equal(window.document.getElementById("connected-section").hidden, true)
	assert.equal(window.document.getElementById("midi-monitor").hidden, true)
	assert.equal(window.document.querySelectorAll(".is-connected").length, 0)
	assert.ok([...inputs, ...outputs].every(value => value.closes === 1))
	assert.equal(window.document.getElementById("include-sysex").disabled, false)
	const status = window.document.getElementById("event-status").textContent
	emit(inputs[1], [0x90, keyboard.message.number, 100])
	const later = port("in-later", "input")
	access.inputs.set(later.id, later)
	access.onstatechange?.({ port: later })
	await new Promise(resolve => setTimeout(resolve, 80))
	assert.equal(window.document.getElementById("event-status").textContent, status)
	assert.equal(window.document.querySelectorAll("#connected-devices article").length, 0)
	await detect.onclick()
	assert.equal(requests, 2)
	assert.equal(detect.getAttribute("aria-pressed"), "true")
	assert.equal(later.connection, "open")
	assert.equal(window.document.getElementById("include-sysex").disabled, true)
	assert.equal(window.document.getElementById("events-table").hidden, true)
	assert.equal(window.document.getElementById("monitor-empty").hidden, false)
	await detect.onclick()
	window.navigator.requestMIDIAccess = async () => { throw new Error("Permission denied") }
	await detect.onclick()
	assert.equal(detect.getAttribute("aria-pressed"), "false")
	assert.equal(detect.disabled, false)
	assert.match(window.document.getElementById("midi-status").textContent, /MIDI access was blocked/)
})
