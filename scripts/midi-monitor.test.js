import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { Window } from "happy-dom"
import { defineMidiMonitor } from "../site/midi-monitor.js"

function fixture(t) {
	const window = new Window()
	t.after(() => window.happyDOM.close())
	defineMidiMonitor(window)
	const monitor = window.document.createElement("midi-event-monitor")
	window.document.body.append(monitor)
	monitor.setAttribute("hold", "0")
	return { window, monitor, root: monitor.shadowRoot }
}

test("one device per component, channel isolation, note velocities and bipolar histories", t => {
	const { window, monitor, root } = fixture(t)
	monitor.setAttribute("device-name", '<img src=x onerror="bad()">')
	const other = window.document.createElement("midi-event-monitor")
	window.document.body.append(other)
	const now = window.performance.now()
	for (const [data, time] of [[[0x91, 60, 100], now - 500], [[0x81, 60, 42], now - 400], [[0xe1, 0, 0], now - 300], [[0xe1, 127, 127], now - 150], [[0xd1, 75], now - 100], [[0xb0, 74, 20], now]]) assert.equal(monitor.receive(data, time), true)
	monitor.render()
	assert.equal(root.querySelector("h2").textContent, '<img src=x onerror="bad()">')
	assert.equal(root.querySelector("img"), null)
	assert.equal(root.querySelectorAll("section").length, 2)
	assert.match(root.textContent, /C4.*ON.*100.*OFF.*42/s)
	assert.match(root.textContent, /CP.*75/s)
	assert.ok(root.querySelector(".pitch .positive").getAttribute("d").length)
	assert.ok(root.querySelector(".pitch .negative").getAttribute("d").length)
	assert.equal(other.shadowRoot.querySelectorAll("section").length, 0)
	monitor.mode = "bars"
	assert.ok(root.querySelector(".metric rect"))
	monitor.setAttribute("format", "hex")
	assert.match(root.querySelector(".pitch output").textContent, /3FFF/)
})

test("input subscription preserves other listeners and detaches on replacement/removal/reconnect", t => {
	const { window, monitor, root } = fixture(t)
	const first = new window.EventTarget(), second = new window.EventTarget()
	let received = 0
	first.addEventListener("midimessage", () => received++)
	const emit = target => { const event = new window.Event("midimessage"); event.data = [0x90, 64, 88]; target.dispatchEvent(event) }
	monitor.input = first
	emit(first); monitor.render()
	assert.match(root.textContent, /E4/)
	monitor.input = second
	emit(first); monitor.render()
	assert.equal(root.querySelectorAll("section").length, 0)
	assert.equal(received, 2)
	emit(second); monitor.render(); assert.match(root.textContent, /E4/)
	monitor.remove(); monitor.clear(); emit(second)
	assert.equal(monitor._state.ports.size, 0)
	assert.equal(monitor._timer, null)
	window.document.body.append(monitor); emit(second)
	assert.equal(monitor._state.ports.size, 1)
	monitor.hidden = true
	assert.equal(monitor._timer, null)
	monitor.hidden = false
	assert.notEqual(monitor._timer, null)
})

test("pause, clear, expiry, bounded histories and malformed messages", t => {
	const { window, monitor, root } = fixture(t)
	for (const data of [[], [1, 2, 3], [0x90], [0x90, 60, 128], [0xc0, 2, 3], [0xf8, 1], [0x90, NaN, 1]]) assert.equal(monitor.receive(data), false)
	assert.equal(monitor._state.ports.size, 0)
	const now = window.performance.now()
	for (let i = 0; i < 500; i++) monitor.receive([0xb0, 7, i % 128], now)
	monitor.receive([0xb0, 39, 5], now)
	monitor.render()
	assert.match(root.textContent, /HRCC 7/)
	assert.equal(monitor._history.get("1:cc:7").length, 1)
	for (let i = 0; i < 500; i++) monitor.receive([0xb0, 1, i % 128], now - 25000 + i * 50)
	assert.equal(monitor._history.get("1:cc:1").length, 160)
	root.querySelector(".pause").click()
	assert.equal(monitor.paused, true)
	assert.equal(monitor.receive([0x90, 60, 100]), false)
	assert.equal(monitor._timer, null)
	assert.equal(root.querySelector(".pause").getAttribute("aria-pressed"), "true")
	root.querySelector(".pause").click()
	monitor.setAttribute("hold", "1")
	monitor.receive([0x90, 60, 100], now - 1000)
	monitor.render()
	assert.match(root.textContent, /C4/)
	monitor.receive([0x80, 60, 45], now - 1000)
	monitor.render()
	assert.equal(root.querySelectorAll("section").length, 0)
	assert.equal(monitor._history.size, 0)
	monitor.receive([0x90, 64, 100])
	root.querySelector(".clear").click()
	assert.equal(monitor._state.ports.size, 0)
	assert.equal(monitor._timer, null)
})

test("npm exports include the component and its dependency without importing the Node store", () => {
	const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)))
	for (const name of ["midi-monitor", "midi-state"]) {
		assert.equal(pkg.exports[`./${name}.js`], `./site/${name}.js`)
		assert.ok(pkg.files.includes(`site/${name}.js`))
	}
})
