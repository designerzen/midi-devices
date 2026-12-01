import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { MidiLearningSession, learnedProfile, learningRecord, learningStorageKey, restoreLearning } from "../site/midi-learning.js"
import { MidiSurface, surfaceBindings } from "../site/midi-surface.js"
import { createSchemaValidator } from "./schemas.js"

const arcana = JSON.parse(readFileSync(new URL("../devices/arcana/strum/arcana-strum.json", import.meta.url)))
const volca = JSON.parse(readFileSync(new URL("../devices/korg/volca-bass/korg-volca-bass.json", import.meta.url)))
const ports = [{ direction: "Input", port: { id: "arcana-usb", name: "ArcanaStrum", manufacturer: "Arcana" } }]

test("guided button capture holds chord notes and advances automatically on final release", () => {
	const session = new MidiLearningSession(arcana)
	session.start()
	assert.equal(session.steps.length, 14)
	assert.equal(session.current.id, "strum-key-1")
	assert.equal(session.receive([0xf8]).handled, false)
	assert.equal(session.receive([0xfe]).handled, false)
	assert.equal(session.count, 0)
	assert.equal(session.receive([0x92, 48, 90], "2026-12-01T12:00:00.001Z").advanced, false)
	assert.equal(session.receive([0x92, 52, 100]).advanced, false)
	assert.equal(session.isHolding, true)
	// First note releases while second note is still held: must not advance yet.
	assert.equal(session.receive([0x82, 48, 0]).advanced, false)
	assert.equal(session.index, 0)
	assert.equal(session.isHolding, true)
	// Final note releases: advances automatically to step 2.
	const finalRelease = session.receive([0x92, 52, 0])
	assert.equal(finalRelease.advanced, true)
	assert.equal(finalRelease.result.id, "strum-key-1")
	assert.deepEqual(finalRelease.result.candidates.map(item => item.message), [{ type: "note", channel: 3, number: 48 }, { type: "note", channel: 3, number: 52 }])
	assert.equal(finalRelease.result.candidates[0].min, 0)
	assert.equal(finalRelease.result.candidates[0].max, 90)
	assert.deepEqual(finalRelease.result.samples[0], { time: "2026-12-01T12:00:00.001Z", bytes: [0x92, 48, 90] })
	assert.equal(session.current.id, "strum-key-2")
	assert.equal(session.candidates.size, 0)
	// Duplicate stray release from the just-completed step is ignored.
	assert.equal(session.receive([0x82, 52, 0]).advanced, false)
	assert.equal(session.index, 1)
	assert.equal(session.advance([]), undefined)
	assert.equal(session.index, 1)
	assert.equal(session.advance([], true).status, "skipped")
	// Velocity-0 / Note-Off-only buttons (e.g. Arcana Strum Ch 11 Note 2 vel 0) map and advance cleanly.
	const velZero = session.receive([0x8a, 2, 0])
	assert.equal(velZero.advanced, true)
	assert.deepEqual(velZero.result.candidates[0].message, { type: "note", channel: 11, number: 2 })
	// Immediate duplicate Note Off for the same note does not skip the next step.
	assert.equal(session.receive([0x8a, 2, 0]).advanced, false)
	assert.equal(session.index, 3)
})

test("CC buttons advance on release, program change buttons advance immediately, and continuous controls wait for Next", () => {
	const session = new MidiLearningSession(arcana)
	session.start()
	// Unsupported messages do not create candidates or advance.
	assert.equal(session.receive([0xb0, 123, 0]).advanced, false)
	assert.equal(session.receive([0xf0, 1, 2, 0xf7]).advanced, false)
	assert.equal(session.candidates.size, 0)
	assert.equal(session.samples.length, 2)
	// CC button: press (>0) then release (0) advances automatically.
	assert.equal(session.receive([0xb1, 64, 127]).advanced, false)
	assert.equal(session.isHolding, true)
	const ccRelease = session.receive([0xb1, 64, 0])
	assert.equal(ccRelease.advanced, true)
	assert.deepEqual(ccRelease.result.candidates[0].message, { type: "cc", channel: 2, number: 64 })
	// Program change button: no release exists in MIDI, so it advances immediately.
	const pcOutcome = session.receive([0xc4, 4])
	assert.equal(pcOutcome.advanced, true)
	assert.deepEqual(pcOutcome.result.candidates[0].message, { type: "programChange", channel: 5, value: 4 })
	// Back returns to the previous step and replaces its result cleanly without duplicating.
	assert.equal(session.back(), true)
	assert.equal(session.index, 1)
	const pcRedo = session.receive([0xc4, 7])
	assert.equal(pcRedo.advanced, true)
	assert.equal(session.results.filter(item => item.id === pcRedo.result.id).length, 1)
	assert.equal(session.results.find(item => item.id === pcRedo.result.id).candidates[0].message.value, 7)
	// Continuous knob captures its full range and waits for explicit Next, capping raw samples at 512.
	const knobSession = new MidiLearningSession(volca)
	const knobIndex = knobSession.steps.findIndex(step => step.kind === "knob")
	knobSession.start(knobIndex)
	for (let value = 0; value < 600; value++) assert.equal(knobSession.receive([0xb4, 74, value % 128]).advanced, false)
	const knobResult = knobSession.commit()
	assert.equal(knobResult.samples.length, 512)
	assert.equal(knobResult.received, 600)
	assert.equal(knobResult.omittedSamples, 88)
	assert.equal(knobResult.candidates[0].min, 0)
	assert.equal(knobResult.candidates[0].max, 127)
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
