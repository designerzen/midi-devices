import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { createMidiIdentifier, messageFeature, profileFeatures } from "../site/midi-identify.js"
import { midiDeviceFolders, MIDI_DEVICE_DIRECTORY } from "../index.js"

const profiles = midiDeviceFolders().map(({ id, path }) => JSON.parse(readFileSync(`${MIDI_DEVICE_DIRECTORY}/${path}/${id}.json`, "utf8")))
const play = (identifier, features) => { for (const feature of features) identifier.observe(feature.startsWith("cc:") ? [0xb0, +feature.slice(3), 64] : [({ note: 0x90, pitchBend: 0xe0, programChange: 0xc0, channelPressure: 0xd0 })[feature], 60, 64]) }

test("channel voice messages become features; mode and system messages do not", () => {
	assert.equal(messageFeature([0xb0, 74, 1]), "cc:74")
	assert.equal(messageFeature([0xb5, 120, 0]), undefined)
	assert.equal(messageFeature([0x93, 60, 100]), "note")
	assert.equal(messageFeature([0xe0, 0, 64]), "pitchBend")
	assert.equal(messageFeature([0xf8]), undefined)
	assert.equal(messageFeature([0xf0, 1, 0xf7]), undefined)
})

test("profile features come from controls, messages and modes", () => {
	assert.deepEqual([...profileFeatures({ controls: [{ cc: 7 }, { message: { type: "pitchBend" } }, { messages: [{ type: "cc", number: 1 }] }], modes: [{ cc: [9] }] })].sort(), ["cc:1", "cc:7", "cc:9", "pitchBend"])
})

test("nothing is reported before any evidence, and unlisted messages give no candidates", () => {
	const identifier = createMidiIdentifier(profiles)
	assert.equal(identifier.status().state, "waiting")
	assert.deepEqual(identifier.candidates(), [])
	identifier.observe([0xb0, 126, 1])
	assert.equal(identifier.status().state, "waiting")
})

test("a rare controller narrows the field more than a common one", () => {
	const common = createMidiIdentifier(profiles), rare = createMidiIdentifier(profiles)
	common.observe([0xb0, 1, 10])
	rare.observe([0xb0, 102, 10])
	assert.ok(rare.status().remaining < common.status().remaining)
})

test("the catalogue's own distinctive controllers rank their device, or an identical twin, near the top", () => {
	let tried = 0, hits = 0
	for (const profile of profiles) {
		const features = [...profileFeatures(profile)].filter(feature => feature.startsWith("cc:"))
		if (features.length < 3 || features.length > 12) continue
		const identifier = createMidiIdentifier(profiles)
		play(identifier, features)
		tried++
		if (identifier.candidates().slice(0, 3).some(candidate => candidate.id === profile.id || candidate.equivalent.includes(profile.id))) hits++
	}
	assert.ok(tried > 20)
	assert.ok(hits / tried > 0.9, `${hits}/${tried}`)
})

test("next-event hints are unobserved features that split the remaining candidates", () => {
	const identifier = createMidiIdentifier(profiles)
	identifier.observe([0xb0, 102, 20])
	const hints = identifier.nextEvents()
	assert.ok(hints.length > 0)
	assert.ok(hints.every(hint => hint.feature !== "cc:102" && hint.splits > 0))
})

test("repeating an event does not strengthen the evidence, and ranges are recorded", () => {
	const identifier = createMidiIdentifier(profiles)
	identifier.observe([0xb0, 102, 3]); const first = identifier.candidates()[0].score
	for (const value of [10, 125, 0]) identifier.observe([0xb0, 102, value])
	assert.equal(identifier.candidates()[0].score, first)
	assert.deepEqual({ ...identifier.observations()["cc:102"], first: 0, last: 0 }, { count: 4, min: 0, max: 125, first: 0, last: 0 })
})

test("a port-name prior can lift a profile above equal evidence", () => {
	const target = profiles.find(profile => profile.id === "digit-cmpsr")
	const identifier = createMidiIdentifier(profiles, { prior: profile => profile.id === target.id ? 3 : 0 })
	identifier.observe([0xb0, 111, 5])
	assert.equal(identifier.candidates()[0].id, target.id)
})

test("declared sends count as features, so a device is identified from what it emits", () => {
	const plain = { id: "plain", name: "Plain", controls: [{ cc: 102 }] }
	const sender = { id: "sender", name: "Sender", controls: [{ cc: 102 }], sends: [{ type: "cc", number: 64 }] }
	assert.ok(profileFeatures(sender).has("cc:64"))
	const identifier = createMidiIdentifier([plain, sender, ...profiles])
	identifier.observe([0xb0, 64, 127]); identifier.observe([0xb0, 102, 9])
	assert.equal(identifier.candidates()[0].id, "sender")
})

test("the DIGIT CMPSR is identified first from its documented capture", () => {
	const identifier = createMidiIdentifier(profiles)
	for (const data of [[0xb0, 64, 0], [0x90, 60, 6], [0x90, 52, 6], [0xb0, 102, 40], [0xb0, 102, 125], [0x80, 60, 0]]) identifier.observe(data)
	assert.equal(identifier.candidates()[0].id, "digit-cmpsr")
	assert.ok(identifier.status().best.confidence > 0.5)
})
