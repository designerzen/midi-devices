import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { MidiLearningSession, learnedProfile, learningRecord, learningStorageKey, restoreLearning } from "../site/midi-learning.js"
import { MidiSurface, surfaceBindings } from "../site/midi-surface.js"
import { createSchemaValidator } from "./schemas.js"

const arcana = JSON.parse(readFileSync(new URL("../devices/arcana/strum/arcana-strum.json", import.meta.url)))
const ports = [{ direction: "Input", port: { id: "arcana-usb", name: "ArcanaStrum", manufacturer: "Arcana" } }]

test("guided capture keeps chord notes, channels, releases and raw evidence until explicit confirmation", () => {
	const session = new MidiLearningSession(arcana)
	session.start()
	assert.equal(session.steps.length, 14)
	assert.equal(session.current.id, "strum-key-1")
	session.receive([0xf8]); session.receive([0xfe])
	assert.equal(session.count, 0)
	session.receive([0x82, 48, 0]) // Release left over from another control.
	assert.equal(session.candidates.size, 0)
	session.receive([0x92, 48, 90], "2026-12-01T12:00:00.001Z")
	session.receive([0x92, 52, 100])
	session.receive([0x82, 48, 0]); session.receive([0x92, 52, 0])
	assert.equal(session.index, 0)
	assert.equal(session.candidates.size, 2)
	const result = session.advance([...session.candidates.keys()])
	assert.equal(result.id, "strum-key-1")
	assert.deepEqual(result.candidates.map(item => item.message), [{ type: "note", channel: 3, number: 48 }, { type: "note", channel: 3, number: 52 }])
	assert.equal(result.candidates[0].min, 0)
	assert.equal(result.candidates[0].max, 90)
	assert.deepEqual(result.samples[1], { time: "2026-12-01T12:00:00.001Z", bytes: [0x92, 48, 90] })
	assert.equal(session.current.id, "strum-key-2")
	assert.equal(session.candidates.size, 0)
	assert.equal(session.advance([]), undefined)
	assert.equal(session.index, 1)
	assert.equal(session.advance([], true).status, "skipped")
})

test("retry discards noise; program values stay distinct; unsupported messages and sample limits are explicit", () => {
	const session = new MidiLearningSession(arcana)
	session.start()
	session.receive([0xb0, 123, 0]); session.receive([0xf0, 1, 2, 0xf7])
	assert.equal(session.candidates.size, 0)
	assert.equal(session.samples.length, 2)
	session.resetCapture()
	session.receive([0xc4, 0]); session.receive([0xc4, 4])
	assert.equal(session.candidates.size, 2)
	assert.deepEqual([...session.candidates.values()].map(item => item.message.value), [0, 4])
	session.resetCapture()
	for (let value = 0; value < 600; value++) session.receive([0xb4, 74, value % 128])
	const result = session.advance([...session.candidates.keys()])
	assert.equal(result.samples.length, 512)
	assert.equal(result.received, 600)
	assert.equal(result.omittedSamples, 88)
	assert.equal(result.candidates[0].min, 0)
	assert.equal(result.candidates[0].max, 127)
})

test("saved learning is scoped to profile and input, survives output changes and rejects corrupt mappings", () => {
	const learned = new Map([["strum-key-1", [{ type: "note", number: 48, channel: 2 }]]])
	const key = learningStorageKey(arcana, ports), context = { mode: "Strum", firmware: "1.0", notes: "Direct USB", mappingBehavior: "fixed" }, record = learningRecord(arcana, learned, [{ id: "strum-key-1", status: "mapped" }], context)
	const storage = { getItem: () => JSON.stringify(record) }
	const restored = new Map()
	const restoredContext = {}
	assert.equal(restoreLearning(storage, key, arcana, restored, restoredContext).length, 1)
	assert.deepEqual(restoredContext, context)
	assert.deepEqual(restored, learned)
	assert.equal(learningStorageKey(arcana, [...ports, { direction: "Output", port: { id: "new-output" } }]), key)
	assert.notEqual(learningStorageKey(arcana, [{ direction: "Input", port: { ...ports[0].port, id: "second-device" } }]), key)
	assert.deepEqual(restoreLearning(storage, key, { ...arcana, id: "other" }, new Map()), [])
	record.mappings = { "strum-key-2": [{ type: "note", channel: 17, number: 48 }], unknown: { type: "note", channel: 1, number: 48 } }
	const rejected = new Map()
	restoreLearning(storage, key, arcana, rejected)
	assert.equal(rejected.size, 0)
	assert.deepEqual(restoreLearning({ getItem() { throw new Error("Storage blocked") } }, key, arcana, new Map()), [])
})

test("exported Arcana profile validates and chord feedback stays lit until the last note releases", () => {
	const learned = new Map([["strum-key-1", [{ type: "note", number: 48, channel: 2 }, { type: "note", number: 52, channel: 2 }]],
		["mode-buttons-duration", [{ type: "programChange", channel: 4, value: 0 }]],
		["mode-buttons-melodic-mode", [{ type: "programChange", channel: 4, value: 3 }]]])
	const exported = learnedProfile(arcana, learned)
	const validate = createSchemaValidator().getSchema("profile.schema.json")
	assert.ok(validate(exported), JSON.stringify(validate.errors))
	assert.equal(arcana.surface.elements[0].message.number, 60)
	assert.equal(exported.surface.elements[0].message, undefined)
	const changes = [], output = { state: "connected", sent: [], send(bytes) { this.sent.push(bytes) } }
	const bindings = surfaceBindings(exported), engine = new MidiSurface({ bindings, output, changed: (binding, value) => changes.push([binding.id, value]) })
	engine.receive([0x91, 48, 90]); engine.receive([0x91, 52, 100])
	engine.receive([0x81, 48, 0])
	assert.equal(engine.values.get("strum-key-1"), 100)
	engine.receive([0x91, 52, 0])
	assert.equal(engine.values.get("strum-key-1"), 0)
	engine.receive([0x91, 52, 80]); engine.receive([0xb1, 123, 0])
	assert.equal(engine.values.get("strum-key-1"), 0)
	engine.receive([0xc3, 0])
	assert.deepEqual(changes.at(-1), ["mode-buttons-duration", 0])
	assert.equal(engine.values.has("mode-buttons-melodic-mode"), false)
	assert.deepEqual(output.sent, [])
	engine.press(bindings.find(binding => binding.id === "mode-buttons-duration"))
	assert.deepEqual(output.sent, [[0xc3, 0]])
})
