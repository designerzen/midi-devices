import { decodeMessage } from "./midi-surface.js?v=__BUILD_COMMIT__"
import { DEVICE_PROFILE_EMAIL, midiPortDetails } from "./midi-connections.js?v=__BUILD_COMMIT__"

export const GITHUB_REPO = "designerzen/midi-devices"
export const GITHUB_BRANCH = "main"
export const GITHUB_NEW_FILE_URL = `https://github.com/${GITHUB_REPO}/new/${GITHUB_BRANCH}`
export const GITHUB_NEW_ISSUE_URL = `https://github.com/${GITHUB_REPO}/issues/new`
export const MAX_GITHUB_URL_LENGTH = 7200
export const MAX_MAILTO_URL_LENGTH = 1800

export const CONNECTION_DIRECTIONS = ["input", "output", "bidirectional", "control"]
export const CONTROL_WIDGETS = ["slider", "toggle", "button", "select", "meter"]
export const MESSAGE_TYPES = ["cc", "note", "pitchBend", "programChange", "channelPressure", "sysex"]
export const SURFACE_ELEMENT_KINDS = [
	"key", "pad", "button", "round-button", "knob", "fader", "switch", "switch3",
	"wheel", "joystick", "xy", "touch", "strip", "horizontal-strip",
	"screen", "matrix", "lightpad", "speaker", "slot",
	"jack", "input", "output", "bidirectional", "power"
]

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const URL_PATTERN = /^https?:\/\/\S+$/

export function slugify(value) {
	return String(value ?? "")
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
}

export function uniqueId(base, used) {
	const root = slugify(base) || "item"
	let candidate = root
	let index = 2
	while (used.has(candidate)) {
		candidate = `${root}-${index}`
		index++
	}
	used.add(candidate)
	return candidate
}

function noteLabel(number) {
	return `${NOTE_NAMES[number % 12]}${Math.floor(number / 12) - 1}`
}

function splitList(value) {
	if (Array.isArray(value)) return value.map((item) => String(item ?? "").trim()).filter(Boolean)
	return String(value ?? "")
		.split(/\r?\n/)
		.map((item) => item.trim())
		.filter(Boolean)
}

function clamp(value, min, max) {
	return Math.max(min, Math.min(max, value))
}

function roundPercent(value) {
	return Math.round(clamp(Number(value) || 0, 0, 100) * 100) / 100
}

export function parseSysexBytes(text) {
	if (Array.isArray(text)) {
		const valid = text.length >= 2 && text[0] === 240 && text.at(-1) === 247 &&
			text.every((item) => item === "value" || (Number.isInteger(item) && item >= 0 && item <= 255))
		return valid ? { bytes: text } : { error: "SysEx bytes must start with F0, end with F7, and contain hex bytes or 'value'." }
	}
	const tokens = String(text ?? "").trim().split(/[\s,]+/).filter(Boolean)
	if (tokens.length < 2) return { error: "Enter at least F0 and F7 for SysEx bytes." }
	const bytes = []
	for (const token of tokens) {
		if (token.toLowerCase() === "value") {
			bytes.push("value")
			continue
		}
		const clean = token.replace(/^0x/i, "")
		if (!/^[0-9a-f]{1,2}$/i.test(clean)) return { error: `Invalid SysEx byte "${token}". Use hex bytes (00–FF) or "value".` }
		bytes.push(parseInt(clean, 16))
	}
	if (bytes[0] !== 240 || bytes.at(-1) !== 247) return { error: "SysEx bytes must start with F0 and end with F7." }
	return { bytes }
}

export function formatSysexBytes(bytes) {
	if (!Array.isArray(bytes)) return String(bytes ?? "")
	return bytes.map((byte) => byte === "value" ? "value" : Number(byte).toString(16).padStart(2, "0").toUpperCase()).join(" ")
}

export function controlsFromObservedEvents(events = []) {
	const byKey = new Map()
	const usedIds = new Set()
	for (const entry of events) {
		const bytes = Array.isArray(entry?.bytes)
			? entry.bytes
			: typeof entry?.hex === "string"
				? entry.hex.trim().split(/\s+/).map((part) => parseInt(part, 16)).filter((n) => Number.isInteger(n))
				: null
		if (!bytes?.length) continue
		const decoded = decodeMessage(bytes)
		if (!decoded) continue
		if (decoded.type === "cc" && decoded.number >= 120) continue
		const key = `${decoded.type}:${decoded.channel}:${decoded.number ?? ""}`
		let existing = byKey.get(key)
		if (!existing) {
			let label
			let baseId
			let widget = "slider"
			let momentary = false
			if (decoded.type === "cc") {
				label = `CC ${decoded.number}`
				baseId = `cc-${decoded.number}`
			} else if (decoded.type === "note") {
				label = `Note ${noteLabel(decoded.number)} (${decoded.number})`
				baseId = `note-${decoded.number}`
				widget = "button"
				momentary = true
			} else if (decoded.type === "programChange") {
				label = `Program change`
				baseId = "program-change"
				widget = "button"
			} else if (decoded.type === "pitchBend") {
				label = "Pitch bend"
				baseId = "pitch-bend"
			} else if (decoded.type === "channelPressure") {
				label = "Channel pressure"
				baseId = "channel-pressure"
			} else {
				continue
			}
			existing = {
				id: uniqueId(baseId, usedIds),
				label,
				widget,
				messageType: decoded.type,
				number: decoded.number ?? "",
				channel: decoded.channel ?? "",
				value: decoded.type === "programChange" ? decoded.value : "",
				sysexBytes: "",
				min: 0,
				max: decoded.type === "pitchBend" ? 16383 : 127,
				step: 1,
				default: "",
				momentary,
				options: []
			}
			byKey.set(key, existing)
		}
	}
	return [...byKey.values()]
}

export function defaultDraft(ports = [], observedEvents = []) {
	const portNames = []
	let manufacturer = ""
	for (const entry of ports) {
		const portName = String(entry?.port?.name ?? "").trim()
		if (portName && !portNames.includes(portName)) portNames.push(portName)
		if (!manufacturer && entry?.port?.manufacturer) manufacturer = String(entry.port.manufacturer).trim()
	}
	const primaryName = portNames[0] || ""
	const manufacturerSlug = slugify(manufacturer)
	const modelSlug = slugify(primaryName)
	const id = manufacturerSlug && modelSlug && !modelSlug.startsWith(`${manufacturerSlug}-`)
		? `${manufacturerSlug}-${modelSlug}`
		: (modelSlug || "")

	return {
		name: primaryName,
		manufacturer,
		manufacturerSlug,
		modelSlug,
		id,
		description: "",
		manufacturerUrl: "",
		productUrl: "",
		portNames,
		ids: id ? [id] : [],
		abilities: [],
		hardwareControls: [],
		notice: "",
		contributorNotes: "",
		firmware: "",
		connections: [],
		documentation: [],
		controls: controlsFromObservedEvents(observedEvents),
		modes: [],
		surface: {
			width: 800,
			height: 400,
			elements: []
		},
		observedPorts: ports.map((entry) => Object.fromEntries(midiPortDetails(entry)))
	}
}

export function draftFromProfile(profile, paths = {}) {
	const id = String(profile?.id ?? "")
	const manufacturer = String(profile?.manufacturer ?? "")
	const name = String(profile?.name ?? "")
	const pathParts = String(paths.devicePath ?? "").split("/").filter(Boolean)
	const manufacturerSlug = pathParts[0] || slugify(manufacturer)
	const modelSlug = pathParts[1] || slugify(name)
	const controls = (profile?.controls ?? []).map((control) => {
		const message = control.message ?? { type: "cc", number: control.cc }
		return {
			id: control.id ?? "",
			label: control.label ?? "",
			widget: control.widget ?? (message.type === "note" ? "button" : "slider"),
			messageType: message.type ?? "cc",
			number: message.number ?? "",
			channel: message.channel ?? "",
			value: message.value ?? "",
			sysexBytes: message.type === "sysex" ? formatSysexBytes(message.bytes) : "",
			min: control.min ?? 0,
			max: control.max ?? (message.type === "pitchBend" ? 16383 : 127),
			step: control.step ?? 1,
			default: control.default ?? "",
			momentary: Boolean(control.momentary),
			options: (control.options ?? []).map((option) => ({ label: option.label ?? "", value: option.value ?? 0 }))
		}
	})
	return {
		name,
		manufacturer,
		manufacturerSlug,
		modelSlug,
		id,
		description: String(profile?.description ?? ""),
		manufacturerUrl: String(profile?.manufacturerUrl ?? ""),
		productUrl: String(profile?.productUrl ?? ""),
		portNames: [...(profile?.portNames ?? [])],
		ids: [...(profile?.ids ?? (id ? [id] : []))],
		abilities: [...(profile?.abilities ?? [])],
		hardwareControls: [...(profile?.hardwareControls ?? [])],
		notice: String(profile?.notice ?? ""),
		contributorNotes: "",
		firmware: "",
		connections: (profile?.connections ?? []).map((conn) => ({
			label: conn.label ?? "",
			connector: conn.connector ?? "",
			direction: conn.direction ?? "bidirectional",
			location: conn.location ?? ""
		})),
		documentation: (profile?.documentation ?? []).map((doc) => ({
			title: doc.title ?? "",
			url: doc.url ?? ""
		})),
		controls,
		modes: (profile?.modes ?? []).map((mode) => ({
			id: mode.id ?? "",
			label: mode.label ?? "",
			cc: (mode.cc ?? []).join(", ")
		})),
		surface: {
			width: profile?.surface?.width ?? 800,
			height: profile?.surface?.height ?? 400,
			elements: (profile?.surface?.elements ?? []).map((el) => ({
				id: el.id ?? "",
				label: el.label ?? "",
				kind: el.kind ?? "button",
				control: el.control ?? "",
				x: el.position?.x ?? 0,
				y: el.position?.y ?? 0,
				width: el.position?.width ?? 10,
				height: el.position?.height ?? 10,
				dark: Boolean(el.dark),
				learnable: el.learnable !== false
			}))
		},
		observedPorts: []
	}
}

export function profileTargetPaths(state) {
	const manufacturerSlug = slugify(state.manufacturerSlug || state.manufacturer) || "unknown-manufacturer"
	const rawModel = slugify(state.modelSlug || state.name) || "new-device"
	const modelSlug = rawModel.startsWith(`${manufacturerSlug}-`) && rawModel.length > manufacturerSlug.length + 1
		? rawModel.slice(manufacturerSlug.length + 1)
		: rawModel
	const defaultId = rawModel.startsWith(`${manufacturerSlug}-`) ? rawModel : `${manufacturerSlug}-${modelSlug}`
	const id = slugify(state.id) || defaultId
	const folder = `devices/${manufacturerSlug}/${modelSlug}`
	return {
		manufacturerSlug,
		modelSlug,
		id,
		folder,
		profilePath: `${folder}/${id}.json`,
		panelPath: `${folder}/panel.svg`
	}
}

function parseOptionalInt(value) {
	if (value === "" || value === null || value === undefined) return undefined
	const parsed = Number(value)
	return Number.isInteger(parsed) ? parsed : NaN
}

export function buildProfile(state) {
	const paths = profileTargetPaths(state)
	const profile = {
		$schema: "../../profile.schema.json",
		id: paths.id,
		schemaVersion: 1,
		name: String(state.name ?? "").trim()
	}

	const manufacturer = String(state.manufacturer ?? "").trim()
	if (manufacturer) profile.manufacturer = manufacturer

	const manufacturerUrl = String(state.manufacturerUrl ?? "").trim()
	if (manufacturerUrl) profile.manufacturerUrl = manufacturerUrl

	const productUrl = String(state.productUrl ?? "").trim()
	if (productUrl) profile.productUrl = productUrl

	const description = String(state.description ?? "").trim()
	if (description) profile.description = description

	const ids = splitList(state.ids)
	if (ids.length) profile.ids = [...new Set(ids)]
	else if (paths.id) profile.ids = [paths.id]

	const portNames = splitList(state.portNames)
	if (portNames.length) profile.portNames = [...new Set(portNames)]

	const connections = (state.connections ?? [])
		.map((item) => ({
			label: String(item.label ?? "").trim(),
			connector: String(item.connector ?? "").trim(),
			direction: String(item.direction ?? "").trim(),
			location: String(item.location ?? "").trim()
		}))
		.filter((item) => item.label || item.connector || item.location)
	if (connections.length) profile.connections = connections

	const abilities = splitList(state.abilities)
	if (abilities.length) profile.abilities = abilities

	const hardwareControls = splitList(state.hardwareControls)
	if (hardwareControls.length) profile.hardwareControls = hardwareControls

	const noticeParts = [String(state.notice ?? "").trim()]
	const firmware = String(state.firmware ?? "").trim()
	if (firmware) noticeParts.push(`Observed firmware: ${firmware}.`)
	const notice = noticeParts.filter(Boolean).join(" ")
	if (notice) profile.notice = notice

	const documentation = (state.documentation ?? [])
		.map((item) => ({
			title: String(item.title ?? "").trim(),
			url: String(item.url ?? "").trim()
		}))
		.filter((item) => item.title || item.url)
	if (documentation.length) profile.documentation = documentation

	const controls = (state.controls ?? [])
		.filter((item) => String(item.label ?? "").trim() || String(item.id ?? "").trim())
		.map((item) => {
			const type = item.messageType || "cc"
			const channel = parseOptionalInt(item.channel)
			const number = parseOptionalInt(item.number)
			const value = parseOptionalInt(item.value)
			const min = parseOptionalInt(item.min)
			const max = parseOptionalInt(item.max)
			const step = parseOptionalInt(item.step)
			const def = parseOptionalInt(item.default)
			const control = {
				id: String(item.id ?? "").trim(),
				label: String(item.label ?? "").trim()
			}
			if (item.widget) control.widget = item.widget
			if (item.momentary) control.momentary = true

			if (type === "cc" && channel === undefined && value === undefined) {
				control.cc = number
			} else {
				const message = { type }
				if (type === "cc" || type === "note") message.number = number
				if (channel !== undefined) message.channel = channel
				if (value !== undefined) message.value = value
				if (type === "sysex") {
					const parsed = parseSysexBytes(item.sysexBytes)
					if (parsed.bytes) message.bytes = parsed.bytes
				}
				control.message = message
			}

			const defaultMax = type === "pitchBend" ? 16383 : 127
			if (min !== undefined && min !== 0) control.min = min
			if (max !== undefined && max !== defaultMax) control.max = max
			if (step !== undefined && step !== 1) control.step = step
			if (def !== undefined) control.default = def
			if (item.widget === "select") {
				control.options = (item.options ?? [])
					.map((opt) => ({ label: String(opt.label ?? "").trim(), value: parseOptionalInt(opt.value) }))
					.filter((opt) => opt.label || opt.value !== undefined)
			}
			return control
		})
	if (controls.length) profile.controls = controls

	const modes = (state.modes ?? [])
		.filter((item) => String(item.label ?? "").trim() || String(item.id ?? "").trim())
		.map((item) => ({
			id: String(item.id ?? "").trim() || slugify(item.label),
			label: String(item.label ?? "").trim(),
			cc: String(item.cc ?? "")
				.split(/[\s,]+/)
				.filter(Boolean)
				.map((part) => Number(part))
		}))
	if (modes.length) profile.modes = modes

	const guiChildren = []
	if (controls.length) guiChildren.push({ type: "controls" })
	if (modes.length) guiChildren.unshift({ type: "mode" })
	if (notice) guiChildren.push({ type: "notes" })
	if (!guiChildren.length) guiChildren.push({ type: "status" })
	profile.gui = { type: "column", children: guiChildren }

	const elements = (state.surface?.elements ?? []).filter((el) => String(el.id ?? "").trim() || String(el.label ?? "").trim())
	if (elements.length) {
		profile.surface = {
			src: "panel.svg",
			width: Math.round(Number(state.surface.width) || 800),
			height: Math.round(Number(state.surface.height) || 400),
			elements: elements.map((el) => {
				const out = {
					id: String(el.id ?? "").trim(),
					label: String(el.label ?? "").trim(),
					kind: el.kind || "button",
					position: {
						x: roundPercent(el.x),
						y: roundPercent(el.y),
						width: roundPercent(el.width),
						height: roundPercent(el.height)
					}
				}
				if (el.control) out.control = String(el.control).trim()
				if (el.dark) out.dark = true
				if (el.learnable === false) out.learnable = false
				return out
			})
		}
	}

	return profile
}

export function validateDraft(state) {
	const errors = []
	const warnings = []
	const paths = profileTargetPaths(state)
	const profile = buildProfile(state)

	if (!profile.name) {
		errors.push({ tab: "basics", field: "name", message: "Device name is required." })
	}
	if (!ID_PATTERN.test(profile.id)) {
		errors.push({ tab: "basics", field: "id", message: "Profile ID must be lowercase kebab-case (letters, numbers and hyphens)." })
	}
	if (!profile.manufacturer) {
		warnings.push({ tab: "basics", field: "manufacturer", message: "Adding the manufacturer helps place the profile in the right folder." })
	}
	if (!profile.description) {
		warnings.push({ tab: "basics", field: "description", message: "A short description helps others recognise this device in the catalogue." })
	}
	if (profile.manufacturerUrl && !URL_PATTERN.test(profile.manufacturerUrl)) {
		errors.push({ tab: "basics", field: "manufacturerUrl", message: "Manufacturer URL must start with http:// or https://." })
	}
	if (profile.productUrl && !URL_PATTERN.test(profile.productUrl)) {
		errors.push({ tab: "basics", field: "productUrl", message: "Product URL must start with http:// or https://." })
	}

	for (const [index, conn] of (profile.connections ?? []).entries()) {
		if (!conn.label || !conn.connector || !conn.location) {
			errors.push({ tab: "hardware", field: `connections.${index}`, message: `Connection #${index + 1} needs a label, connector type and location.` })
		}
		if (!CONNECTION_DIRECTIONS.includes(conn.direction)) {
			errors.push({ tab: "hardware", field: `connections.${index}`, message: `Connection #${index + 1} has an invalid direction.` })
		}
	}

	for (const [index, doc] of (profile.documentation ?? []).entries()) {
		if (!doc.title || !URL_PATTERN.test(doc.url)) {
			errors.push({ tab: "hardware", field: `documentation.${index}`, message: `Documentation link #${index + 1} needs a title and a valid http(s) URL.` })
		}
	}

	const controlIds = new Set()
	for (const [index, item] of (state.controls ?? []).entries()) {
		if (!String(item.label ?? "").trim() && !String(item.id ?? "").trim()) continue
		const id = String(item.id ?? "").trim()
		const label = String(item.label ?? "").trim()
		const type = item.messageType || "cc"
		if (!id) errors.push({ tab: "controls", field: `controls.${index}.id`, message: `Control #${index + 1} needs an ID.` })
		else if (controlIds.has(id)) errors.push({ tab: "controls", field: `controls.${index}.id`, message: `Duplicate control ID "${id}".` })
		else controlIds.add(id)
		if (!label) errors.push({ tab: "controls", field: `controls.${index}.label`, message: `Control #${index + 1} needs a label.` })
		if (!MESSAGE_TYPES.includes(type)) {
			errors.push({ tab: "controls", field: `controls.${index}.messageType`, message: `Control "${label || id || index + 1}" has an unsupported MIDI message type.` })
		}
		if (type === "cc" || type === "note") {
			const number = parseOptionalInt(item.number)
			if (!Number.isInteger(number) || number < 0 || number > 127) {
				errors.push({ tab: "controls", field: `controls.${index}.number`, message: `Control "${label || id || index + 1}" needs a ${type.toUpperCase()} number between 0 and 127.` })
			}
		}
		if (type === "sysex") {
			const parsed = parseSysexBytes(item.sysexBytes)
			if (parsed.error) errors.push({ tab: "controls", field: `controls.${index}.sysexBytes`, message: `Control "${label || id || index + 1}": ${parsed.error}` })
		}
		const channel = parseOptionalInt(item.channel)
		if (channel !== undefined && (!Number.isInteger(channel) || channel < 1 || channel > 16)) {
			errors.push({ tab: "controls", field: `controls.${index}.channel`, message: `Control "${label || id || index + 1}" channel must be between 1 and 16.` })
		}
		const value = parseOptionalInt(item.value)
		if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 127)) {
			errors.push({ tab: "controls", field: `controls.${index}.value`, message: `Control "${label || id || index + 1}" fixed value must be between 0 and 127.` })
		}
		const min = parseOptionalInt(item.min)
		const max = parseOptionalInt(item.max)
		if (min !== undefined && (!Number.isInteger(min) || min < 0 || min > 16383)) {
			errors.push({ tab: "controls", field: `controls.${index}.min`, message: `Control "${label || id || index + 1}" min must be 0–16383.` })
		}
		if (max !== undefined && (!Number.isInteger(max) || max < 0 || max > 16383)) {
			errors.push({ tab: "controls", field: `controls.${index}.max`, message: `Control "${label || id || index + 1}" max must be 0–16383.` })
		}
		if (Number.isInteger(min) && Number.isInteger(max) && min > max) {
			errors.push({ tab: "controls", field: `controls.${index}.min`, message: `Control "${label || id || index + 1}" min cannot exceed max.` })
		}
		if (item.widget === "select") {
			const options = (item.options ?? []).filter((opt) => String(opt.label ?? "").trim())
			if (!options.length) {
				errors.push({ tab: "controls", field: `controls.${index}.options`, message: `Select control "${label || id || index + 1}" needs at least one option.` })
			} else {
				for (const opt of options) {
					const optVal = parseOptionalInt(opt.value)
					if (!Number.isInteger(optVal) || optVal < 0 || optVal > 16383) {
						errors.push({ tab: "controls", field: `controls.${index}.options`, message: `Select option "${opt.label}" needs an integer value between 0 and 16383.` })
					}
				}
			}
		}
	}

	for (const [index, mode] of (profile.modes ?? []).entries()) {
		if (!mode.id || !mode.label) {
			errors.push({ tab: "hardware", field: `modes.${index}`, message: `Control mode #${index + 1} needs an ID and label.` })
		}
		if (!mode.cc.length || mode.cc.some((n) => !Number.isInteger(n) || n < 0 || n > 127)) {
			errors.push({ tab: "hardware", field: `modes.${index}`, message: `Control mode "${mode.label || index + 1}" needs comma-separated CC numbers (0–127).` })
		}
	}

	if (profile.surface) {
		const { width, height, elements } = profile.surface
		if (!Number.isInteger(width) || width < 1 || width > 8192 || !Number.isInteger(height) || height < 1 || height > 8192) {
			errors.push({ tab: "panel", field: "surface", message: "Panel width and height must be integers between 1 and 8192." })
		}
		const elementIds = new Set()
		for (const [index, el] of elements.entries()) {
			if (!el.id) errors.push({ tab: "panel", field: `surface.${index}`, message: `Panel element #${index + 1} needs an ID.` })
			else if (elementIds.has(el.id)) errors.push({ tab: "panel", field: `surface.${index}`, message: `Duplicate panel element ID "${el.id}".` })
			else elementIds.add(el.id)
			if (!SURFACE_ELEMENT_KINDS.includes(el.kind)) {
				errors.push({ tab: "panel", field: `surface.${index}`, message: `Panel element "${el.label || el.id}" has an unsupported kind.` })
			}
			if (el.control && !controlIds.has(el.control)) {
				errors.push({ tab: "panel", field: `surface.${index}`, message: `Panel element "${el.label || el.id}" references unknown control "${el.control}".` })
			}
			const { x, y, width: w, height: h } = el.position
			if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 100.001 || y + h > 100.001) {
				errors.push({ tab: "panel", field: `surface.${index}`, message: `Panel element "${el.label || el.id}" exceeds the 0–100% diagram bounds.` })
			}
		}
	}

	return { valid: errors.length === 0, errors, warnings, profile, paths }
}

export function formatProfileJson(profile) {
	return `${JSON.stringify(profile, null, "\t")}\n`
}

function escapeXml(value) {
	return String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
}

// Generates a monochrome accessible SVG that passes scripts/validate.js checks.
export function generatePanelSvg(profile) {
	const width = profile.surface?.width || 800
	const height = profile.surface?.height || 400
	const elements = profile.surface?.elements ?? []
	const title = escapeXml(`${profile.name || "MIDI device"} hardware panel diagram`)
	const desc = escapeXml(`Schematic panel layout for ${profile.name || "MIDI device"} with ${elements.length} mapped elements.`)

	const shapes = elements.map((el) => {
		const x = Math.round((el.position.x / 100) * width * 10) / 10
		const y = Math.round((el.position.y / 100) * height * 10) / 10
		const w = Math.round((el.position.width / 100) * width * 10) / 10
		const h = Math.round((el.position.height / 100) * height * 10) / 10
		const cx = Math.round((x + w / 2) * 10) / 10
		const cy = Math.round((y + h / 2) * 10) / 10
		const r = Math.max(2, Math.round((Math.min(w, h) / 2 - 2) * 10) / 10)
		const id = escapeXml(el.id)
		const label = escapeXml(el.label || el.id)
		const fill = el.dark ? "#000" : "#fff"
		const ink = el.dark ? "#fff" : "#000"

		let inner
		if (el.kind === "knob") {
			inner = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="#000" stroke-width="2"/><line x1="${cx}" y1="${cy}" x2="${cx}" y2="${Math.round((cy - r + 2) * 10) / 10}" stroke="${ink}" stroke-width="2"/>`
		} else if (el.kind === "round-button" || el.kind === "jack" || el.kind === "input" || el.kind === "output" || el.kind === "bidirectional") {
			inner = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="#000" stroke-width="2"/>`
		} else if (el.kind === "fader") {
			const trackX = cx
			const capY = Math.round((cy - Math.min(8, h * 0.12)) * 10) / 10
			const capH = Math.max(6, Math.round(Math.min(16, h * 0.24) * 10) / 10)
			inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="#fff" stroke="#000" stroke-width="1.5"/><line x1="${trackX}" y1="${y + 6}" x2="${trackX}" y2="${y + h - 6}" stroke="#000" stroke-width="2"/><rect x="${x + 3}" y="${capY}" width="${Math.max(4, w - 6)}" height="${capH}" rx="2" fill="#000" stroke="#000" stroke-width="1"/>`
		} else if (el.kind === "joystick" || el.kind === "xy") {
			inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#fff" stroke="#000" stroke-width="2"/><line x1="${x}" y1="${cy}" x2="${x + w}" y2="${cy}" stroke="#000" stroke-width="1"/><line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + h}" stroke="#000" stroke-width="1"/><circle cx="${cx}" cy="${cy}" r="${Math.max(3, Math.min(w, h) * 0.18)}" fill="#000" stroke="#000" stroke-width="1"/>`
		} else if (el.kind === "screen") {
			inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="#000" stroke="#000" stroke-width="2"/>`
		} else {
			const rx = el.kind === "key" ? 1 : 4
			inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="#000" stroke-width="2"/>`
		}
		return `\t<g id="${id}" data-kind="${escapeXml(el.kind)}"><title>${label}</title>${inner}</g>`
	})

	return [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
		`\t<title>${title}</title>`,
		`\t<desc>${desc}</desc>`,
		`\t<rect x="2" y="2" width="${width - 4}" height="${height - 4}" rx="12" fill="#fff" stroke="#000" stroke-width="3"/>`,
		...shapes,
		`</svg>`,
		""
	].join("\n")
}

function submissionSummaryLines(state, profile, paths, observedPorts = []) {
	const lines = [
		`Device: ${profile.name || "Unnamed MIDI device"}`,
		`Manufacturer: ${profile.manufacturer || "Not specified"}`,
		`Profile ID: ${paths.id}`,
		`Target file: ${paths.profilePath}`
	]
	if (profile.portNames?.length) lines.push(`Port names: ${profile.portNames.join(", ")}`)
	if (state.firmware) lines.push(`Firmware: ${state.firmware}`)
	if (profile.controls?.length) lines.push(`Controls mapped: ${profile.controls.length}`)
	if (profile.surface?.elements?.length) lines.push(`Panel elements: ${profile.surface.elements.length}`)
	if (state.contributorNotes) lines.push(`Contributor notes: ${state.contributorNotes}`)
	const ports = observedPorts.length ? observedPorts : (state.observedPorts ?? [])
	if (ports.length) {
		lines.push("", "Observed Web MIDI ports:")
		for (const port of ports) {
			lines.push(`- ${port.Direction || "Port"}: ${port["Port name"] || "Unnamed"} (Manufacturer: ${port.Manufacturer || "Not reported"}, Version: ${port.Version || "Not reported"})`)
		}
	}
	return lines
}

export function githubPullRequestSubmission(state, { observedPorts = [] } = {}) {
	const paths = profileTargetPaths(state)
	const profile = buildProfile(state)
	const json = formatProfileJson(profile)
	const commitMessage = `Add ${profile.name || paths.id} MIDI device profile`
	const prDescription = [
		...submissionSummaryLines(state, profile, paths, observedPorts),
		"",
		"Submitted via the MIDI Device Discovery profile editor."
	].join("\n")

	const fullParams = new URLSearchParams({
		filename: paths.profilePath,
		value: json,
		message: commitMessage,
		description: prDescription
	})
	const fullUrl = `${GITHUB_NEW_FILE_URL}?${fullParams.toString()}`
	if (fullUrl.length <= MAX_GITHUB_URL_LENGTH) {
		return { url: fullUrl, prefilled: true, filePath: paths.profilePath, commitMessage, prDescription, json }
	}

	const fallbackParams = new URLSearchParams({
		filename: paths.profilePath,
		message: commitMessage,
		description: prDescription
	})
	return {
		url: `${GITHUB_NEW_FILE_URL}?${fallbackParams.toString()}`,
		prefilled: false,
		filePath: paths.profilePath,
		commitMessage,
		prDescription,
		json
	}
}

export function githubIssueSubmission(state, { observedPorts = [] } = {}) {
	const paths = profileTargetPaths(state)
	const profile = buildProfile(state)
	const json = formatProfileJson(profile)
	const title = `Add device profile: ${profile.name || paths.id}`
	const summary = submissionSummaryLines(state, profile, paths, observedPorts).join("\n")
	const fullBody = `${summary}\n\n\`\`\`json\n${json}\`\`\``

	const fullParams = new URLSearchParams({ title, body: fullBody })
	const fullUrl = `${GITHUB_NEW_ISSUE_URL}?${fullParams.toString()}`
	if (fullUrl.length <= MAX_GITHUB_URL_LENGTH) {
		return { url: fullUrl, prefilled: true, title, body: fullBody, json }
	}

	const shortBody = `${summary}\n\n(Profile JSON copied to clipboard — paste it below or attach \`${paths.id}.json\`.)`
	const shortParams = new URLSearchParams({ title, body: shortBody })
	return {
		url: `${GITHUB_NEW_ISSUE_URL}?${shortParams.toString()}`,
		prefilled: false,
		title,
		body: fullBody,
		json
	}
}

export function emailSubmission(state, { observedPorts = [] } = {}) {
	const paths = profileTargetPaths(state)
	const profile = buildProfile(state)
	const json = formatProfileJson(profile)
	const filename = `${paths.id}.json`
	const subject = `MIDI device profile: ${profile.name || "Unnamed MIDI device"}`
	const summary = submissionSummaryLines(state, profile, paths, observedPorts).join("\r\n")
	const fullBody = [
		"Please add this MIDI device profile to the midi-devices catalogue.",
		"",
		summary,
		"",
		`Profile JSON (${paths.profilePath}):`,
		json
	].join("\r\n")

	const fullMailto = `mailto:${DEVICE_PROFILE_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(fullBody)}`
	if (fullMailto.length <= MAX_MAILTO_URL_LENGTH) {
		return {
			to: DEVICE_PROFILE_EMAIL,
			subject,
			body: fullBody,
			fullBody,
			mailto: fullMailto,
			jsonIncluded: true,
			filename
		}
	}

	const shortBody = [
		"Please add this MIDI device profile to the midi-devices catalogue.",
		"",
		summary,
		"",
		`Note: The full profile JSON is too long for a mailto link. Please attach the downloaded ${filename} file (and panel.svg if created) before sending.`
	].join("\r\n")
	const shortMailto = `mailto:${DEVICE_PROFILE_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(shortBody)}`
	return {
		to: DEVICE_PROFILE_EMAIL,
		subject,
		body: shortBody,
		fullBody,
		mailto: shortMailto,
		jsonIncluded: false,
		filename
	}
}
