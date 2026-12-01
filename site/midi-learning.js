import { decodeMessage } from "./midi-surface.js?v=__BUILD_COMMIT__"

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
const noteName = number => `${NOTE_NAMES[number % 12]}${Math.floor(number / 12) - 1}`
const editable = new Set(["key", "pad", "button", "round-button", "knob", "fader", "switch", "switch3", "wheel", "joystick", "xy", "touch", "strip", "horizontal-strip", "lightpad"])
const buttonKinds = new Set(["key", "pad", "button", "round-button", "switch", "switch3"])

export const isButtonControl = part => buttonKinds.has(part?.kind)
export const learningSteps = profile => (profile.surface?.elements ?? []).filter(part => editable.has(part.kind) && part.learnable !== false)
export const mappingMessages = mapping => Array.isArray(mapping) ? mapping : mapping ? [mapping] : []
export const messageKey = message => `${message.type}:${message.channel}:${message.number ?? ""}:${message.type === "programChange" ? message.value ?? "" : ""}`

export function messageLabel(message) {
	switch (message.type) {
		case "note": return `Note ${noteName(message.number)} (${message.number}) · Ch ${message.channel}`
		case "cc": return `CC ${message.number} · Ch ${message.channel}`
		case "programChange": return `Program ${message.value} · Ch ${message.channel}`
		case "pitchBend": return `Pitch bend · Ch ${message.channel}`
		case "channelPressure": return `Channel pressure · Ch ${message.channel}`
		default: return `${message.type} · Ch ${message.channel}`
	}
}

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
		this.lastCompletedKeys = new Set()
		this.resetCapture()
	}
	get current() { return this.steps[this.index] }
	get isButton() { return isButtonControl(this.current) }
	get isHolding() { return this.activeNotes.size > 0 || this.activeCCs.size > 0 }
	resetCapture() {
		this.candidates = new Map()
		this.activeNotes = new Set()
		this.activeCCs = new Set()
		this.samples = []
		this.count = 0
		this.lastRaw = null
	}
	start(index = 0) {
		this.index = Math.max(0, Math.min(index, Math.max(0, this.steps.length - 1)))
		this.results = []
		this.lastCompletedKeys = new Set()
		this.active = this.steps.length > 0
		this.resetCapture()
	}
	goTo(index) {
		if (index < 0 || index >= this.steps.length) return false
		this.index = index
		this.active = true
		this.lastCompletedKeys = new Set()
		this.resetCapture()
		return true
	}
	back() { return this.goTo(this.index - 1) }
	stop() { this.active = false; this.lastCompletedKeys = new Set(); this.resetCapture() }
	recordCandidate(message, value) {
		const key = messageKey(message)
		let candidate = this.candidates.get(key)
		if (!candidate) {
			candidate = { message, min: value, max: value, count: 0 }
			this.candidates.set(key, candidate)
		}
		candidate.min = Math.min(candidate.min, value)
		candidate.max = Math.max(candidate.max, value)
		candidate.count++
		return candidate
	}
	receive(data, time = new Date().toISOString()) {
		if (!this.active || !this.current || data[0] >= 248) return { handled: false, advanced: false }
		this.count++
		this.lastRaw = Array.from(data)
		if (this.samples.length < 512) this.samples.push({ time, bytes: this.lastRaw })
		const decoded = decodeMessage(data)
		// All Sound Off / All Notes Off releases any notes currently held on that channel.
		if (decoded?.type === "cc" && (decoded.number === 120 || decoded.number === 123)) {
			const hadNotes = this.activeNotes.size > 0
			for (const noteId of [...this.activeNotes]) if (noteId.startsWith(`${decoded.channel}:`)) this.activeNotes.delete(noteId)
			if (hadNotes && !this.isHolding && this.candidates.size > 0) return { handled: true, advanced: true, result: this.commit() }
			return { handled: true, advanced: false }
		}
		if (!decoded || (decoded.type === "cc" && decoded.number >= 120)) return { handled: true, advanced: false }
		const message = learnedMessage(decoded), key = messageKey(message)
		if (decoded.type === "note") {
			const noteId = `${decoded.channel}:${decoded.number}`
			if (decoded.value === 0) {
				// Ignore duplicate/stray release from the control that just completed.
				if (!this.candidates.has(key) && this.lastCompletedKeys.has(key)) return { handled: true, advanced: false }
				if (!this.candidates.has(key)) {
					// Some controllers (such as Arcana Strum keys) emit a velocity-0 Note / Note Off on press.
					this.recordCandidate(message, 0)
					if (this.isButton && !this.isHolding) return { handled: true, advanced: true, result: this.commit() }
					return { handled: true, advanced: false }
				}
				this.recordCandidate(message, 0)
				this.activeNotes.delete(noteId)
				if (!this.isHolding && this.candidates.size > 0) return { handled: true, advanced: true, result: this.commit() }
				return { handled: true, advanced: false }
			}
			this.lastCompletedKeys.clear()
			this.recordCandidate(message, decoded.value)
			this.activeNotes.add(noteId)
			return { handled: true, advanced: false }
		}
		if (decoded.type === "cc") {
			const ccId = `${decoded.channel}:${decoded.number}`
			if (this.isButton) {
				if (decoded.value === 0) {
					if (this.activeCCs.has(ccId)) {
						this.recordCandidate(message, 0)
						this.activeCCs.delete(ccId)
						if (!this.isHolding && this.candidates.size > 0) return { handled: true, advanced: true, result: this.commit() }
						return { handled: true, advanced: false }
					}
					if (!this.candidates.has(key) && this.lastCompletedKeys.has(key)) return { handled: true, advanced: false }
					this.recordCandidate(message, 0)
					return { handled: true, advanced: false }
				}
				this.lastCompletedKeys.clear()
				this.recordCandidate(message, decoded.value)
				this.activeCCs.add(ccId)
				return { handled: true, advanced: false }
			}
			this.lastCompletedKeys.clear()
			this.recordCandidate(message, decoded.value)
			return { handled: true, advanced: false }
		}
		if (decoded.type === "programChange") {
			this.lastCompletedKeys.clear()
			this.recordCandidate(message, decoded.value)
			// Program change has no release event in MIDI; advance immediately for button controls.
			if (this.isButton && !this.isHolding) return { handled: true, advanced: true, result: this.commit() }
			return { handled: true, advanced: false }
		}
		this.lastCompletedKeys.clear()
		this.recordCandidate(message, decoded.value)
		return { handled: true, advanced: false }
	}
	commit(selected = [...this.candidates.keys()]) {
		return this.advance(selected, false)
	}
	advance(selected = [], skipped = false) {
		if (!this.active || (!skipped && !selected.length)) return
		const candidates = [...this.candidates].filter(([key]) => selected.includes(key)).map(([, candidate]) => structuredClone(candidate))
		const result = {
			id: this.current.id,
			label: this.current.label,
			status: skipped ? "skipped" : "mapped",
			candidates: skipped ? [] : candidates,
			samples: this.samples.slice(),
			received: this.count,
			omittedSamples: Math.max(0, this.count - this.samples.length)
		}
		const existing = this.results.findIndex(item => item.id === result.id)
		if (existing >= 0) this.results[existing] = result
		else this.results.push(result)
		this.lastCompletedKeys = skipped ? new Set() : new Set(selected)
		this.index++
		this.active = this.index < this.steps.length
		this.resetCapture()
		return result
	}
}
