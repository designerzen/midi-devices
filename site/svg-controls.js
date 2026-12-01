import { MidiSurface, surfaceBindings, decodeMessage } from "./midi-surface.js?v=__BUILD_COMMIT__"
import { MidiLearningSession, learnedMessage, learnedProfile, learningRecord, learningStorageKey, messageKey, messageLabel, restoreLearning } from "./midi-learning.js?v=__BUILD_COMMIT__"

const SVG = "http://www.w3.org/2000/svg"
const drawings = new Map()
const editable = new Set(["key", "pad", "button", "round-button", "knob", "fader", "switch", "switch3", "wheel", "joystick", "xy", "touch", "strip", "horizontal-strip", "lightpad"])
const make = (tag, text) => {
	const node = document.createElement(tag)
	if (text !== undefined) node.textContent = text
	return node
}

// Each card has its own shadow root: SVG IDs and artwork styles stay isolated.
export function createSvgControls({ profile, url, ports, sysexEnabled, learned = new Map() }) {
	const storageKey = learningStorageKey(profile, ports)
	let storage
	try { storage = window.localStorage } catch { /* Export remains available without storage. */ }
	const context = { mode: "", firmware: "", notes: "", mappingBehavior: "unknown" }
	let observations = restoreLearning(storage, storageKey, profile, learned, context)
	const session = new MidiLearningSession(profile)
	const container = make("section")
	container.className = "live-controls"
	container.setAttribute("aria-label", `${profile.name} live controls`)
	const toolbar = make("div")
	toolbar.className = "control-toolbar"
	const channel = make("select")
	for (let n = 1; n <= 16; n++) {
		const option = make("option", `Channel ${n}`)
		option.value = n
		channel.append(option)
	}
	const channelLabel = make("label", "MIDI channel ")
	channelLabel.append(channel)
	const outputs = ports.filter(entry => entry.direction === "Output").map(entry => entry.port)
	const output = make("select")
	for (const port of outputs) {
		const option = make("option", port.name || port.id)
		option.value = port.id
		output.append(option)
	}
	if (!outputs.length) output.append(make("option", "No MIDI output — feedback only"))
	output.disabled = !outputs.length
	const outputLabel = make("label", "Send to ")
	outputLabel.append(output)
	const learn = make("button", "Learn mapping")
	learn.type = "button"
	learn.disabled = !ports.some(entry => entry.direction === "Input")
	learn.setAttribute("aria-pressed", "false")
	const stop = make("button", "Release notes")
	stop.type = "button"
	const hint = make("p", "Use the highlighted controls: drag knobs/sliders; press keys or pads. Tab and arrow keys also work. Hardware feedback requires a matching MIDI input and channel. Unmapped controls can be assigned with Learn mapping.")
	const status = make("p", "Loading interactive SVG…")
	status.className = "control-status"
	status.setAttribute("role", "status")
	const host = make("div")
	host.className = "svg-control-host"
	const root = host.attachShadow({ mode: "open" })
	toolbar.append(outputLabel, channelLabel, learn, stop)
	const wizard = make("details")
	wizard.className = "device-learning"
	wizard.append(make("summary", "Learn this device"), make("p", "Work through each control in order. Press and release buttons, or move continuous controls through their range. Use only the named control, then review the detected messages and choose Save and next. Repeat the action to check it is consistent. Skip controls that send no MIDI. Nothing captured here is sent back to the device."))
	const source = make("select")
	const inputs = ports.filter(entry => entry.direction === "Input").map(entry => entry.port)
	for (const port of inputs) {
		const option = make("option", port.name || port.id)
		option.value = port.id
		source.append(option)
	}
	const sourceLabel = make("label", "Learn from ")
	sourceLabel.append(source)
	const setupFields = make("div")
	setupFields.className = "learning-context"
	for (const [field, labelText] of [["mode", "Device mode / preset (optional)"], ["firmware", "Firmware (optional)"], ["notes", "Setup notes (optional)"]]) {
		const label = make("label", labelText), input = make("input")
		input.type = "text"; input.maxLength = 2000; input.value = context[field]
		input.addEventListener("change", () => { context[field] = input.value; persist() })
		label.append(input); setupFields.append(label)
	}
	const behaviorLabel = make("label", "Mapping behavior")
	const behavior = make("select")
	for (const [value, text] of [["unknown", "Not confirmed"], ["fixed", "Fixed hardware mappings"], ["configurable", "Depends on mode / preset"]]) {
		const option = make("option", text); option.value = value; behavior.append(option)
	}
	behavior.value = context.mappingBehavior
	behavior.addEventListener("change", () => { context.mappingBehavior = behavior.value; persist() })
	behaviorLabel.append(behavior); setupFields.append(behaviorLabel)
	const startLearning = make("button", "Start guided learning")
	startLearning.type = "button"
	startLearning.disabled = true
	startLearning.dataset.action = "start-learning"
	const stepHeading = make("h3", "")
	stepHeading.setAttribute("role", "status")
	const captureStatus = make("p", "")
	const candidates = make("div")
	candidates.className = "learning-candidates"
	const candidateRows = new Map()
	const nextStep = make("button", "Save and next")
	nextStep.dataset.action = "next-learning"
	const retryStep = make("button", "Retry control")
	retryStep.dataset.action = "retry-learning"
	const skipStep = make("button", "Skip control")
	skipStep.dataset.action = "skip-learning"
	const cancelLearning = make("button", "Stop learning")
	cancelLearning.dataset.action = "stop-learning"
	const stepActions = make("div")
	stepActions.className = "control-toolbar"
	for (const button of [nextStep, retryStep, skipStep, cancelLearning]) { button.type = "button"; stepActions.append(button) }
	stepActions.hidden = true
	const saveStatus = make("p", learned.size ? `${learned.size} saved mappings restored for this input.` : "")
	saveStatus.setAttribute("role", "status")
	const exports = make("div")
	exports.className = "control-toolbar"
	const downloadProfile = make("button", "Download learned profile")
	downloadProfile.dataset.action = "export-profile"
	const downloadCapture = make("button", "Download observations")
	downloadCapture.dataset.action = "export-observations"
	for (const button of [downloadProfile, downloadCapture]) { button.type = "button"; exports.append(button) }
	wizard.append(sourceLabel, setupFields, startLearning, stepHeading, captureStatus, candidates, stepActions, saveStatus, exports)
	container.append(toolbar, wizard, host, hint, status)
	let disposed = false, loaded = false, learning = false, pending, bindings = [], nodes = new Map()
	const earlyMessages = new Map()
	const timers = new Map()
	const engine = new MidiSurface({ bindings, output: outputs[0], sysexEnabled,
		error: error => { status.textContent = `MIDI send failed: ${error.message}` },
		changed: (binding, value, source) => {
			const node = nodes.get(binding.id)
			if (!node) return
			node.dataset.value = value
			node.dataset.active = String(binding.button && binding.message?.type !== "programChange" && value > binding.min)
			node.dataset.source = source
			if (binding.button) node.setAttribute("aria-pressed", node.dataset.active)
			else node.setAttribute("aria-valuenow", value)
			const label = binding.options?.find(option => option.value === value)?.label ?? value
			node.setAttribute("aria-label", `${binding.label}: ${label}`)
			node.querySelector(".live-value").textContent = binding.button ? "" : label
			node.classList.add("activity")
			clearTimeout(timers.get(binding.id))
			timers.set(binding.id, setTimeout(() => { node.classList.remove("activity"); timers.delete(binding.id) }, 450))
			status.textContent = `${source === "received" ? "Received" : "Sent"}: ${binding.label} · ${label}`
		}
	})
	const reset = () => { engine.releaseAll(); engine.values.clear(); engine.receivedNotes.clear(); for (const node of nodes.values()) { node.dataset.active = "false"; node.classList.remove("activity"); node.removeAttribute("aria-valuenow"); node.setAttribute("aria-pressed", "false"); node.querySelector(".live-value").textContent = "" } }
	const persist = () => {
		try {
			storage.setItem(storageKey, JSON.stringify(learningRecord(profile, learned, observations, context)))
			saveStatus.textContent = `Saved ${learned.size} mappings in this browser for this MIDI input. Export the profile to share or contribute it.`
		} catch { saveStatus.textContent = "Browser storage is unavailable. Mappings work for this session; download the learned profile and observations to keep them." }
	}
	const applyMapping = (id, mapping) => {
		learned.set(id, mapping)
		const binding = bindings.find(item => item.id === id)
		if (binding) {
			engine.receivedNotes.delete(id)
			Object.assign(binding, surfaceBindings(profile, learned).find(item => item.id === id))
			binding.configure()
			engine.update(binding, 0, "received")
		}
	}
	const clearCandidates = () => { candidateRows.clear(); candidates.replaceChildren() }
	const renderCapture = () => {
		for (const [key, candidate] of session.candidates) {
			let row = candidateRows.get(key)
			if (!row) {
				const label = make("label"), checkbox = make("input"), text = make("span")
				checkbox.type = "checkbox"; checkbox.checked = true
				checkbox.addEventListener("change", () => { nextStep.disabled = ![...candidateRows.values()].some(row => row.checkbox.checked) })
				label.append(checkbox, text); candidates.append(label)
				row = { checkbox, text }; candidateRows.set(key, row)
			}
			const shared = bindings.filter(binding => binding.id !== session.current?.id && binding.messages.some(message => messageKey(message) === key)).map(binding => binding.label)
			row.text.textContent = `${messageLabel(candidate.message)} · values ${candidate.min}–${candidate.max} · ${candidate.count} messages${shared.length ? ` · also mapped to ${shared.join(", ")}; check before saving` : ""}`
		}
		captureStatus.textContent = session.count ? `${session.count} messages observed. Uncheck unrelated messages. Release the control before continuing.${session.count > 512 ? " The observations export retains the first 512 samples for this step." : ""}${!session.candidates.size ? " No supported mapping detected; retry or skip. Raw messages will be included in observations." : ""}` : "Waiting for you to press and release, or move, the named hardware control."
		nextStep.disabled = ![...candidateRows.values()].some(row => row.checkbox.checked)
	}
	const renderWizard = () => {
		for (const [id, node] of nodes) node.toggleAttribute("data-learning-target", session.active && id === session.current.id)
		stepActions.hidden = !session.active
		startLearning.hidden = session.active
		learn.disabled = !inputs.length || session.active
		channel.disabled = source.disabled = session.active
		output.disabled = !outputs.length || session.active
		if (session.active) {
			stepHeading.textContent = `Control ${session.index + 1} of ${session.steps.length}: ${session.current.label}`
			stepHeading.tabIndex = -1
			stepHeading.focus()
			renderCapture()
		} else {
			stepHeading.textContent = session.index === session.steps.length && session.steps.length ? `Learning complete: ${session.results.filter(item => item.status === "mapped").length} mapped, ${session.results.filter(item => item.status === "skipped").length} skipped.` : "Learning stopped. Confirmed mappings are kept."
			captureStatus.textContent = "Use the hardware to check the GUI feedback. Download observations to retain the raw evidence and the learned profile to contribute mappings."
		}
	}
	startLearning.addEventListener("click", () => {
		learningState(false); reset(); clearCandidates(); session.start(); renderWizard()
		startLearning.textContent = "Restart guided learning"
	})
	const advance = skipped => {
		const keys = [...candidateRows].filter(([, row]) => row.checkbox.checked).map(([key]) => key)
		const result = session.advance(keys, skipped)
		if (!result) return
		if (!skipped) applyMapping(result.id, result.candidates.map(candidate => candidate.message))
		observations = [...observations.filter(item => item.id !== result.id), { ...result, capturedAt: new Date().toISOString(), input: { id: source.value, name: inputs.find(port => port.id === source.value)?.name } }]
		persist(); clearCandidates(); renderWizard()
	}
	nextStep.addEventListener("click", () => advance(false))
	skipStep.addEventListener("click", () => advance(true))
	retryStep.addEventListener("click", () => { session.resetCapture(); clearCandidates(); renderCapture() })
	cancelLearning.addEventListener("click", () => { session.active = false; clearCandidates(); renderWizard() })
	const download = (data, filename) => {
		const blob = new Blob([JSON.stringify(data, null, "\t") + "\n"], { type: "application/json" })
		const url = URL.createObjectURL(blob), anchor = make("a")
		anchor.href = url; anchor.download = filename
		container.append(anchor); anchor.click(); anchor.remove()
		setTimeout(() => URL.revokeObjectURL(url), 1000)
	}
	downloadProfile.addEventListener("click", () => download(learnedProfile(profile, learned, context), `${profile.id}.json`))
	downloadCapture.addEventListener("click", () => download({ ...learningRecord(profile, learned, observations, context), inProgress: session.active ? { id: session.current.id, samples: session.samples, received: session.count } : null }, `${profile.id}-observations.json`))
	channel.addEventListener("change", () => { reset(); engine.channel = Number(channel.value); status.textContent = `Listening on channel ${channel.value}; explicitly mapped channels are preserved.` })
	output.addEventListener("change", () => { reset(); engine.output = outputs.find(port => port.id === output.value) })
	const learningState = enabled => {
		learning = enabled; pending = undefined
		learn.setAttribute("aria-pressed", String(enabled))
		learn.textContent = enabled ? "Cancel learning" : "Learn mapping"
		host.toggleAttribute("data-learning", enabled)
		status.textContent = enabled ? "Select an SVG control, then press or move that control on your hardware." : "MIDI learning cancelled."
	}
	learn.addEventListener("click", () => learningState(!learning))
	stop.addEventListener("click", () => { engine.releaseAll(); status.textContent = "Released notes held by this page." })
	const release = () => engine.releaseAll()
	window.addEventListener("blur", release)
	window.addEventListener("pagehide", release)
	const hidden = () => { if (document.hidden) release() }
	document.addEventListener("visibilitychange", hidden)

	const ready = (async () => {
		try {
			if (!url || !profile.surface) throw new Error("No SVG surface is defined for this profile.")
			if (!drawings.has(url)) drawings.set(url, fetch(url).then(response => {
				if (!response.ok) throw new Error("The SVG could not be loaded.")
				return response.text()
			}).catch(error => { drawings.delete(url); throw error }))
			const source = await drawings.get(url)
			if (disposed) return
			const parsed = new DOMParser().parseFromString(source, "image/svg+xml")
			if (parsed.querySelector("parsererror") || parsed.documentElement.localName !== "svg") throw new Error("Invalid SVG drawing.")
			const svg = document.importNode(parsed.documentElement, true)
			// Registry artwork is passive: never activate scripts, embedded HTML or links.
			for (const node of svg.querySelectorAll("script, foreignObject, iframe, animate, animateTransform, set, a")) node.remove()
			for (const node of [svg, ...svg.querySelectorAll("*")]) {
				for (const attribute of [...node.attributes]) if (/^on/i.test(attribute.name) || (/href$/i.test(attribute.name) && !attribute.value.startsWith("#"))) node.removeAttribute(attribute.name)
				if (node.hasAttribute("data-part")) { node.removeAttribute("role"); node.removeAttribute("tabindex"); node.removeAttribute("aria-disabled") }
			}
			svg.setAttribute("role", "group")
			const style = make("style", `
				:host { display:block; overflow:auto; border-radius:8px; background:white; color:black; }
				svg { display:block; width:100%; min-width:620px; height:auto; }
				[data-live] { cursor:pointer; touch-action:none; outline:none; }
				[data-live] .live-hit { fill:#007c80 !important; fill-opacity:.08 !important; stroke:#007c80 !important; stroke-opacity:.45 !important; stroke-width:2px !important; vector-effect:non-scaling-stroke; }
				[data-live]:hover .live-hit, [data-live]:focus-visible .live-hit { stroke-opacity:1 !important; stroke-width:3px !important; fill-opacity:.2 !important; }
				[data-live][aria-disabled=true] { cursor:default; }
				[data-live][aria-disabled=true] .live-hit { fill-opacity:0 !important; stroke-opacity:0 !important; }
				:host([data-learning]) [data-live] .live-hit { stroke:#805300 !important; stroke-opacity:.8 !important; stroke-dasharray:4 3; }
				[data-live][data-active=true] .live-hit { fill-opacity:.55 !important; stroke-opacity:1 !important; }
				[data-live].activity .live-hit { fill:#f0a000 !important; fill-opacity:.4 !important; stroke:#a65b00 !important; stroke-opacity:1 !important; }
				[data-live][data-learning-target] .live-hit { fill:#f0a000 !important; fill-opacity:.25 !important; stroke:#805300 !important; stroke-opacity:1 !important; stroke-width:4px !important; stroke-dasharray:6 3; }
				.live-value { font: bold 12px system-ui; fill:#004b4e; stroke:white; stroke-width:3px; paint-order:stroke; pointer-events:none; }
			`)
			root.append(style, svg)
			bindings = surfaceBindings(profile, learned).filter(binding => editable.has(binding.kind))
			engine.bindings = bindings
			const regions = new Map([...svg.querySelectorAll("[data-surface-control]")].map(node => [node.getAttribute("data-surface-control"), node]))
			for (const binding of bindings) {
				let node = regions.get(binding.id)
				if (!node) {
					node = document.createElementNS(SVG, "g")
					node.setAttribute("data-surface-control", binding.id)
					const rect = document.createElementNS(SVG, "rect")
					const box = binding.position
					for (const [key, value] of Object.entries({ x: box.x * profile.surface.width / 100, y: box.y * profile.surface.height / 100, width: box.width * profile.surface.width / 100, height: box.height * profile.surface.height / 100 })) rect.setAttribute(key, value)
					node.append(rect)
					svg.append(node)
				}
				nodes.set(binding.id, node)
				node.removeAttribute("aria-hidden")
				node.setAttribute("data-live", binding.id)
				node.setAttribute("tabindex", "0")
				const rect = node.querySelector("rect")
				rect?.classList.add("live-hit")
				const value = document.createElementNS(SVG, "text")
				value.classList.add("live-value")
				value.setAttribute("aria-hidden", "true")
				value.setAttribute("x", binding.position.x * profile.surface.width / 100 + 3)
				value.setAttribute("y", binding.position.y * profile.surface.height / 100 + 14)
				node.append(value)
				const configure = () => {
					node.setAttribute("role", binding.button ? "button" : "slider")
					node.setAttribute("aria-label", binding.label)
					node.setAttribute("aria-disabled", String(!binding.message || !engine.output || binding.readOnly))
					if (!binding.button) { node.setAttribute("aria-valuemin", binding.min); node.setAttribute("aria-valuemax", binding.max); node.setAttribute("aria-valuenow", binding.default ?? binding.min) }
				}
				configure()
				let drag
				const chooseLearn = () => {
					if (session.active) return true
					if (!learning) return false
					pending = binding
					status.textContent = `Learning ${binding.label}: press or move it on your hardware.`
					return true
				}
				node.addEventListener("pointerdown", event => {
					if (event.button !== 0) return
					event.preventDefault(); node.focus()
					if (chooseLearn() || !binding.message || binding.readOnly || !engine.output || drag) return
					node.setPointerCapture(event.pointerId)
					drag = { id: event.pointerId, x: event.clientX, y: event.clientY, value: engine.values.get(binding.id) ?? binding.default ?? binding.min }
					if (binding.button) engine.press(binding)
				})
				node.addEventListener("pointermove", event => {
					if (!drag || drag.id !== event.pointerId || binding.button) return
					const distance = binding.kind === "horizontal-strip" ? event.clientX - drag.x : drag.y - event.clientY
					engine.set(binding, drag.value + distance * (binding.max - binding.min) / (event.shiftKey ? 1000 : 160))
				})
				const end = event => { if (drag?.id === event.pointerId) { engine.release(binding.id); drag = undefined } }
				for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) node.addEventListener(name, end)
				node.addEventListener("keydown", event => {
					if (event.key === "Escape") { learningState(false); if (session.active) { session.active = false; clearCandidates(); renderWizard() }; release(); return }
					if ([" ", "Enter"].includes(event.key)) {
						event.preventDefault()
						if (!event.repeat && !chooseLearn() && binding.button) engine.press(binding)
					} else if (!binding.button && ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft", "Home", "End"].includes(event.key)) {
						event.preventDefault()
						if (learning || session.active || !binding.message) return
						const current = engine.values.get(binding.id) ?? binding.default ?? binding.min
						const direction = ["ArrowUp", "ArrowRight"].includes(event.key) ? 1 : -1
						const next = binding.options ? binding.options[Math.max(0, Math.min(binding.options.length - 1, binding.options.findIndex(option => option.value === current) + direction))].value : current + direction * binding.step * (event.shiftKey ? 10 : 1)
						engine.set(binding, event.key === "Home" ? binding.min : event.key === "End" ? binding.max : next)
					}
				})
				node.addEventListener("keyup", event => { if ([" ", "Enter"].includes(event.key)) { event.preventDefault(); engine.release(binding.id) } })
				node.addEventListener("blur", () => { engine.release(binding.id); drag = undefined })
				binding.configure = configure
			}
			loaded = true
			startLearning.disabled = !inputs.length || !session.steps.length
			const mapped = bindings.filter(binding => binding.message).length
			status.textContent = `${mapped} mapped SVG controls. ${engine.output ? "Ready to send MIDI." : "No output: incoming feedback and learning only."}`
			if (!mapped) status.textContent += " Use Learn mapping to assign configurable controls."
			for (const data of earlyMessages.values()) engine.receive(data)
			earlyMessages.clear()
		} catch (error) { if (!disposed) status.textContent = `Interactive controls unavailable: ${error.message}` }
	})()
	return {
		element: container, ready,
		receive(data, sourcePort) {
			if (disposed) return
			if (!loaded) {
				const decoded = decodeMessage(data)
				if (decoded) {
					const key = `${decoded.type}:${decoded.channel}:${decoded.number ?? ""}`
					earlyMessages.delete(key)
					earlyMessages.set(key, Array.from(data))
				}
				return
			}
			if (session.active && (!sourcePort || sourcePort.id === source.value)) {
				if (session.receive(data)) renderCapture()
			}
			if (learning && pending) {
				const decoded = decodeMessage(data)
				if (decoded && !(decoded.type === "note" && decoded.value === 0) && !(decoded.type === "cc" && decoded.number >= 120)) {
					const message = learnedMessage(decoded)
					const target = pending
					applyMapping(target.id, message)
					persist()
					learningState(false)
				}
			}
			engine.receive(data)
		},
		dispose() {
			disposed = true
			engine.releaseAll()
			for (const timer of timers.values()) clearTimeout(timer)
			window.removeEventListener("blur", release)
			window.removeEventListener("pagehide", release)
			document.removeEventListener("visibilitychange", hidden)
		}
	}
}
