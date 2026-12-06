import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { Window } from "happy-dom"
import { createSchemaValidator } from "./schemas.js"
import {
	GITHUB_NEW_FILE_URL,
	GITHUB_NEW_ISSUE_URL,
	MAX_GITHUB_URL_LENGTH,
	MAX_MAILTO_URL_LENGTH,
	buildProfile,
	controlsFromObservedEvents,
	defaultDraft,
	draftFromProfile,
	emailSubmission,
	formatProfileJson,
	generatePanelSvg,
	githubIssueSubmission,
	githubPullRequestSubmission,
	parseSysexBytes,
	profileTargetPaths,
	slugify,
	validateDraft
} from "../site/device-editor.js"
import { createDeviceEditor } from "../site/device-editor-ui.js"
import { DEVICE_PROFILE_EMAIL } from "../site/midi-connections.js"

const validateSchema = createSchemaValidator().getSchema("profile.schema.json")

test("defaultDraft pre-fills port metadata, slugs and observed MIDI events", () => {
	const ports = [
		{ direction: "Input", port: { id: "in-1", name: "Super Synth MK2", manufacturer: "Acme Audio", version: "1.2", state: "connected", connection: "open" } },
		{ direction: "Output", port: { id: "out-1", name: "Super Synth MK2", manufacturer: "Acme Audio", version: "1.2", state: "connected", connection: "open" } }
	]
	const observed = [
		{ hex: "B0 4A 64" }, // Ch 1 CC 74
		{ hex: "B0 4A 7F" }, // Duplicate CC 74 on Ch 1
		{ hex: "91 3C 50" }, // Ch 2 Note 60
		{ hex: "C0 05" }     // Ch 1 Program Change 5
	]
	const draft = defaultDraft(ports, observed)
	assert.equal(draft.name, "Super Synth MK2")
	assert.equal(draft.manufacturer, "Acme Audio")
	assert.equal(draft.id, "acme-audio-super-synth-mk2")
	assert.deepEqual(draft.portNames, ["Super Synth MK2"])
	assert.equal(draft.controls.length, 3)
	assert.equal(draft.controls[0].messageType, "cc")
	assert.equal(draft.controls[0].number, 74)
	assert.equal(draft.controls[1].messageType, "note")
	assert.equal(draft.controls[1].number, 60)
	assert.equal(draft.controls[1].channel, 2)
	assert.equal(draft.controls[2].messageType, "programChange")
	assert.equal(draft.controls[2].value, 5)
})

test("full editor draft builds a profile that passes profile.schema.json validation", () => {
	const state = {
		...defaultDraft(),
		name: "Acme Poly 8",
		manufacturer: "Acme Audio",
		manufacturerSlug: "acme-audio",
		modelSlug: "poly-8",
		id: "acme-audio-poly-8",
		description: "Eight-voice polyphonic MIDI synthesizer.",
		manufacturerUrl: "https://acme.example",
		productUrl: "https://acme.example/poly-8",
		portNames: ["Acme Poly 8", "Poly 8 MIDI"],
		ids: ["acme-audio-poly-8"],
		abilities: ["Velocity-sensitive keyboard", "Filter CC control"],
		hardwareControls: ["37 full-size keys", "4 rotary encoders"],
		notice: "Enable CC transmit in global settings.",
		firmware: "v1.4",
		connections: [
			{ label: "USB MIDI", connector: "USB-C", direction: "bidirectional", location: "Rear panel" },
			{ label: "MIDI Out", connector: "5-pin DIN", direction: "output", location: "Rear panel" }
		],
		documentation: [
			{ title: "Owner's Manual", url: "https://acme.example/poly-8/manual.pdf" }
		],
		controls: [
			{ id: "cutoff", label: "Filter cutoff", widget: "slider", messageType: "cc", number: 74, channel: "", value: "", sysexBytes: "", min: 0, max: 127, step: 1, default: 64, momentary: false, options: [] },
			{ id: "pad-1", label: "Pad 1", widget: "button", messageType: "note", number: 36, channel: 10, value: "", sysexBytes: "", min: 0, max: 127, step: 1, default: "", momentary: true, options: [] },
			{ id: "waveform", label: "Waveform", widget: "select", messageType: "cc", number: 70, channel: 1, value: "", sysexBytes: "", min: 0, max: 127, step: 1, default: "", momentary: false, options: [{ label: "Saw", value: 0 }, { label: "Square", value: 64 }] },
			{ id: "pitch", label: "Pitch bend", widget: "slider", messageType: "pitchBend", number: "", channel: "", value: "", sysexBytes: "", min: 0, max: 16383, step: 1, default: 8192, momentary: false, options: [] },
			{ id: "sysex-tune", label: "Master tune", widget: "slider", messageType: "sysex", number: "", channel: "", value: "", sysexBytes: "F0 7E 7F value F7", min: 0, max: 127, step: 1, default: "", momentary: false, options: [] }
		],
		modes: [
			{ id: "synth", label: "Synth mode", cc: "70, 74" }
		],
		surface: {
			width: 800,
			height: 400,
			elements: [
				{ id: "cutoff-knob", label: "Cutoff", kind: "knob", control: "cutoff", x: 10, y: 15, width: 10, height: 20, dark: false, learnable: true },
				{ id: "pad-1-el", label: "Pad 1", kind: "pad", control: "pad-1", x: 30, y: 15, width: 12, height: 20, dark: false, learnable: true }
			]
		}
	}

	const result = validateDraft(state)
	assert.equal(result.valid, true, JSON.stringify(result.errors))
	assert.equal(result.paths.profilePath, "devices/acme-audio/poly-8/acme-audio-poly-8.json")
	assert.equal(validateSchema(result.profile), true, JSON.stringify(validateSchema.errors))
	assert.equal(result.profile.controls[0].cc, 74)
	assert.deepEqual(result.profile.controls[4].message, { type: "sysex", bytes: [240, 126, 127, "value", 247] })
	assert.ok(result.profile.notice.includes("Observed firmware: v1.4."))
})

test("validateDraft reports schema and bounds errors clearly", () => {
	const bad = {
		...defaultDraft(),
		name: "",
		id: "Invalid ID!",
		productUrl: "ftp://not-http",
		controls: [
			{ id: "dup", label: "A", widget: "slider", messageType: "cc", number: 200, channel: 17, value: "", sysexBytes: "", min: 100, max: 50, step: 1, default: "", momentary: false, options: [] },
			{ id: "dup", label: "B", widget: "select", messageType: "sysex", number: "", channel: "", value: "", sysexBytes: "01 02", min: 0, max: 127, step: 1, default: "", momentary: false, options: [] }
		],
		surface: {
			width: 800,
			height: 400,
			elements: [
				{ id: "el-1", label: "Out of bounds", kind: "knob", control: "missing-ctrl", x: 95, y: 10, width: 10, height: 10 }
			]
		}
	}
	const result = validateDraft(bad)
	assert.equal(result.valid, false)
	const messages = result.errors.map((e) => e.message).join("\n")
	assert.match(messages, /Device name is required/)
	assert.match(messages, /Product URL must start with http/)
	assert.match(messages, /between 0 and 127/)
	assert.match(messages, /channel must be between 1 and 16/)
	assert.match(messages, /min cannot exceed max/)
	assert.match(messages, /Duplicate control ID/)
	assert.match(messages, /start with F0 and end with F7/)
	assert.match(messages, /needs at least one option/)
	assert.match(messages, /unknown control/)
	assert.match(messages, /exceeds the 0–100% diagram bounds/)
})

test("generatePanelSvg produces valid monochrome SVG with matching surface IDs", () => {
	const state = {
		...defaultDraft(),
		name: "Test Controller",
		manufacturer: "TestCo",
		surface: {
			width: 800,
			height: 400,
			elements: [
				{ id: "knob-1", label: "Cutoff", kind: "knob", x: 10, y: 10, width: 10, height: 20 },
				{ id: "fader-1", label: "Volume", kind: "fader", x: 25, y: 10, width: 8, height: 50 },
				{ id: "key-60", label: "C4", kind: "key", x: 40, y: 50, width: 6, height: 40, dark: true }
			]
		}
	}
	const profile = buildProfile(state)
	const svg = generatePanelSvg(profile)
	assert.ok(svg.includes("<title>Test Controller hardware panel diagram</title>"))
	assert.ok(svg.includes("<desc>"))
	assert.ok(svg.includes('id="knob-1"'))
	assert.ok(svg.includes('id="fader-1"'))
	assert.ok(svg.includes('id="key-60"'))
	for (const [, colour] of svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)) {
		assert.ok(["#000", "#fff", "none"].includes(colour), `unexpected colour: ${colour}`)
	}
})

test("GitHub PR, GitHub Issue, and Email submissions handle both short and large profiles", () => {
	const small = {
		...defaultDraft([{ direction: "Input", port: { id: "p1", name: "MiniPad", manufacturer: "Maker" } }]),
		name: "MiniPad",
		manufacturer: "Maker",
		description: "Compact pad controller."
	}
	const pr = githubPullRequestSubmission(small)
	assert.equal(pr.prefilled, true)
	assert.ok(pr.url.startsWith(GITHUB_NEW_FILE_URL))
	assert.ok(pr.url.length <= MAX_GITHUB_URL_LENGTH)
	const prUrl = new URL(pr.url)
	assert.equal(prUrl.searchParams.get("filename"), "devices/maker/minipad/maker-minipad.json")
	assert.equal(prUrl.searchParams.get("value"), formatProfileJson(buildProfile(small)))

	const issue = githubIssueSubmission(small)
	assert.equal(issue.prefilled, true)
	assert.ok(issue.url.startsWith(GITHUB_NEW_ISSUE_URL))

	const email = emailSubmission(small)
	assert.equal(email.to, DEVICE_PROFILE_EMAIL)
	assert.equal(email.jsonIncluded, true)
	assert.ok(email.mailto.startsWith(`mailto:${DEVICE_PROFILE_EMAIL}`))
	assert.ok(email.mailto.length <= MAX_MAILTO_URL_LENGTH)

	// Large profile with 80 controls exceeds URL limits cleanly
	const large = {
		...small,
		controls: Array.from({ length: 80 }, (_, i) => ({
			id: `cc-${i}`,
			label: `Controller ${i} with a descriptive label`,
			widget: "slider",
			messageType: "cc",
			number: i,
			channel: 1,
			value: "",
			sysexBytes: "",
			min: 0,
			max: 127,
			step: 1,
			default: "",
			momentary: false,
			options: []
		}))
	}
	const largePr = githubPullRequestSubmission(large)
	assert.equal(largePr.prefilled, false)
	assert.equal(new URL(largePr.url).searchParams.get("value"), null)
	assert.equal(new URL(largePr.url).searchParams.get("filename"), "devices/maker/minipad/maker-minipad.json")

	const largeEmail = emailSubmission(large)
	assert.equal(largeEmail.jsonIncluded, false)
	assert.ok(largeEmail.mailto.length <= MAX_MAILTO_URL_LENGTH)
	assert.ok(largeEmail.body.includes("attach the downloaded maker-minipad.json"))
	assert.ok(largeEmail.fullBody.includes('"cc-79"'))
})

test("draftFromProfile round-trips a real catalogue profile without schema regressions", () => {
	const original = JSON.parse(readFileSync(new URL("../devices/korg/volca-bass/korg-volca-bass.json", import.meta.url), "utf8"))
	const draft = draftFromProfile(original, { devicePath: "korg/volca-bass" })
	const result = validateDraft(draft)
	assert.equal(result.valid, true, JSON.stringify(result.errors))
	assert.equal(validateSchema(result.profile), true, JSON.stringify(validateSchema.errors))
	assert.equal(result.paths.profilePath, "devices/korg/volca-bass/korg-volca-bass.json")
})

test("interactive device editor UI captures live MIDI, builds panel presets, and exposes PR & Email submission", async (t) => {
	const window = new Window({ url: "https://example.test/midi-devices/", settings: { disableCSSFileLoading: true, disableJavaScriptEvaluation: true } })
	const originals = new Map()
	for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, localStorage: window.localStorage })) {
		originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
		Object.defineProperty(globalThis, key, { configurable: true, value })
	}
	t.after(async () => {
		await window.happyDOM.close()
		for (const [key, descriptor] of originals) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]
	})

	const container = window.document.createElement("section")
	window.document.body.append(container)
	const editor = createDeviceEditor({
		container,
		getManufacturers: () => [{ id: "acme", name: "Acme Audio" }],
		getCatalogueDevices: () => [],
		getObservedEvents: () => [{ hex: "B0 07 7F" }]
	})

	// Open for an unmatched connected device
	editor.openForPorts(
		[{ direction: "Input", port: { id: "in-1", name: "Mystery Box", manufacturer: "Acme Audio", state: "connected", connection: "open" } }],
		[{ hex: "B0 07 7F" }]
	)
	assert.equal(editor.getState().name, "Mystery Box")
	assert.equal(editor.getState().controls.length, 1)

	// Switch to MIDI controls tab and enable live MIDI capture
	container.querySelector('[data-tab="controls"]').click()
	const captureBtn = [...container.querySelectorAll("button")].find((b) => b.textContent.includes("Capture controls live"))
	captureBtn.click()
	assert.equal(editor.receiveMidi({ id: "in-1" }, [0xB0, 74, 100]), true)
	assert.equal(editor.getState().controls.length, 2)
	assert.equal(editor.getState().controls[1].number, 74)

	// Switch to Panel layout tab and place all controls
	container.querySelector('[data-tab="panel"]').click()
	const placeBtn = [...container.querySelectorAll("button")].find((b) => b.textContent.includes("Place all controls"))
	placeBtn.click()
	assert.equal(editor.getState().surface.elements.length, 2)

	// Switch to Review & Submit tab and verify both GitHub PR and Email actions are ready
	container.querySelector('[data-tab="submit"]').click()
	const prBtn = container.querySelector('[data-action="submit-github-pr"]')
	const emailLink = container.querySelector('[data-action="submit-email"]')
	assert.equal(prBtn.disabled, false)
	assert.ok(emailLink.href.startsWith(`mailto:${DEVICE_PROFILE_EMAIL}`))
	assert.equal(validateSchema(buildProfile(editor.getState())), true)
})
