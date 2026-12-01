import { decodeMessage } from "./midi-surface.js?v=__BUILD_COMMIT__"

const editable = new Set(["key", "pad", "button", "round-button", "knob", "fader", "switch", "switch3", "wheel", "joystick", "xy", "touch", "strip", "horizontal-strip", "lightpad"])
export const learningSteps = profile => (profile.surface?.elements ?? []).filter(part => editable.has(part.kind) && part.learnable !== false)
export const mappingMessages = mapping => Array.isArray(mapping) ? mapping : mapping ? [mapping] : []
export const messageKey = message => `${message.type}:${message.channel}:${message.number ?? ""}:${message.type === "programChange" ? message.value ?? "" : ""}`
export const messageLabel = message => `${message.type}${message.number === undefined ? "" : ` ${message.number}`}${message.type === "programChange" ? ` ${message.value}` : ""} · channel ${message.channel}`

export function learnedMessage(decoded) {
	const { value, ...message } = decoded
	return message.type === "programChange" ? { ...message, value } : message
}

function validMessage(message) {
	if (!message || !["note", "cc", "pitchBend", "programChange", "channelPressure"].includes(message.type)) return false
	if (!Number.isInteger(message.channel) || message.channel < 1 || message.channel > 16) return false
	if (["note", "cc"].includes(message.type) && (!Number.isInteger(message.number) || message.number < 0 || message.number > 127)) return false
	return message.value === undefined || (Number.isInteger(message.value) && message.value >= 0 && message.value <= 127)
}

export function learningStorageKey(profile, ports) {
	const inputs = ports.filter(entry => entry.direction === "Input").map(({ port }) => [port.id, port.name ?? "", port.manufacturer ?? ""]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
	return `midi-learned-v1:${JSON.stringify([profile.id, inputs])}`
}

export function restoreLearning(storage, key, profile, learned, context = {}) {
	try {
		const saved = JSON.parse(storage.getItem(key) ?? "null")
		if (saved?.version !== 1 || saved.profileId !== profile.id) return []
		for (const field of ["mode", "firmware", "notes", "mappingBehavior"]) if (typeof saved.context?.[field] === "string") context[field] = saved.context[field].slice(0, 2000)
		const ids = new Set(learningSteps(profile).map(part => part.id))
		for (const [id, mapping] of Object.entries(saved.mappings ?? {})) {
			const messages = mappingMessages(mapping)
			if (ids.has(id) && messages.length && messages.length <= 128 && messages.every(validMessage) && !learned.has(id)) learned.set(id, mapping)
		}
		return Array.isArray(saved.observations) ? saved.observations.filter(item => ids.has(item?.id)) : []
	} catch { return [] }
}

export function learningRecord(profile, learned, observations, context = {}) {
	return { version: 1, profileId: profile.id, capturedAt: new Date().toISOString(), context: { ...context }, mappings: Object.fromEntries(learned), observations }
}

// The exported file uses existing profile schema fields, including multi-message controls.
export function learnedProfile(profile, learned, context = {}) {
	const result = structuredClone(profile)
	const used = new Set((result.controls ?? []).map(control => control.id))
	result.controls ??= []
	for (const part of result.surface?.elements ?? []) {
		const messages = mappingMessages(learned.get(part.id))
		if (!messages.length) continue
		let id = `learned-${part.id}`
		while (used.has(id)) id += "-observed"
		used.add(id)
		result.controls.push({ id, label: part.label, message: messages[0], ...(messages.length > 1 ? { messages } : {}), widget: ["note", "programChange"].includes(messages[0].type) ? "button" : "slider" })
		delete part.message
		part.control = id
		part.learnable = true
	}
	result.notice = `${result.notice ?? ""} Mappings learned from observed hardware MIDI. Confirm the device mode and firmware before sharing these as factory defaults.`.trim()
	if (context.mode) result.notice += ` Observed mode / preset: ${context.mode}.`
	if (context.firmware) result.notice += ` Observed firmware: ${context.firmware}.`
	return result
}

export class MidiLearningSession {
	constructor(profile) {
		this.steps = learningSteps(profile)
		this.index = 0
		this.active = false
		this.results = []
		this.resetCapture()
	}
	get current() { return this.steps[this.index] }
	resetCapture() { this.candidates = new Map(); this.samples = []; this.count = 0 }
	start() { this.index = 0; this.results = []; this.active = this.steps.length > 0; this.resetCapture() }
	receive(data, time = new Date().toISOString()) {
		if (!this.active || !this.current || data[0] >= 248) return false
		this.count++
		if (this.samples.length < 512) this.samples.push({ time, bytes: Array.from(data) })
		const decoded = decodeMessage(data)
		if (!decoded || (decoded.type === "cc" && decoded.number >= 120)) return true
		const message = learnedMessage(decoded), key = messageKey(message)
		let candidate = this.candidates.get(key)
		// A previous step's note release must not create a new mapping.
		if (!candidate && decoded.type === "note" && decoded.value === 0) return true
		if (!candidate) {
			candidate = { message, min: decoded.value, max: decoded.value, count: 0 }
			this.candidates.set(key, candidate)
		}
		candidate.min = Math.min(candidate.min, decoded.value)
		candidate.max = Math.max(candidate.max, decoded.value)
		candidate.count++
		return true
	}
	advance(selected = [], skipped = false) {
		if (!this.active || (!skipped && !selected.length)) return
		const candidates = [...this.candidates].filter(([key]) => selected.includes(key)).map(([, candidate]) => structuredClone(candidate))
		const result = { id: this.current.id, label: this.current.label, status: skipped ? "skipped" : "mapped", candidates: skipped ? [] : candidates, samples: this.samples.slice(), received: this.count, omittedSamples: Math.max(0, this.count - this.samples.length) }
		this.results.push(result)
		this.index++
		this.active = this.index < this.steps.length
		this.resetCapture()
		return result
	}
}
