import { MidiSurface, surfaceBindings, decodeMessage } from "./midi-surface.js?v=__BUILD_COMMIT__"
import { MidiLearningSession, learnedProfile, learningRecord, learningStorageKey, messageLabel, restoreLearning } from "./midi-learning.js?v=__BUILD_COMMIT__"
import { describeMidiMessage } from "./midi-connections.js?v=__BUILD_COMMIT__"

const SVG = "http://www.w3.org/2000/svg"
const drawings = new Map()
const editable = new Set(["key", "pad", "button", "round-button", "knob", "fader", "switch", "switch3", "wheel", "joystick", "xy", "touch", "strip", "horizontal-strip", "lightpad"])
const make = (tag, text, className) => {
	const node = document.createElement(tag)
	if (text !== undefined) node.textContent = text
	if (className) node.className = className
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
	const container = make("section", undefined, "live-controls")
	container.setAttribute("aria-label", `${profile.name} live controls`)

	const outputs = ports.filter(entry => entry.direction === "Output").map(entry => entry.port)
	const inputs = ports.filter(entry => entry.direction === "Input").map(entry => entry.port)

	// Primary toolbar (hidden while guided learning is active)
	const toolbar = make("div", undefined, "control-toolbar")
	const startLearning = make("button", "Learn controls")
	startLearning.type = "button"
	startLearning.disabled = true
	startLearning.dataset.action = "start-learning"
	startLearning.setAttribute("aria-pressed", "false")

	const output = make("select")
	for (const port of outputs) {
		const option = make("option", port.name || port.id)
		option.value = port.id
		output.append(option)
	}
	if (!outputs.length) output.append(make("option", "No MIDI output"))
	output.disabled = !outputs.length
	const outputLabel = make("label", "Send to ")
	outputLabel.append(output)
	outputLabel.hidden = !outputs.length

	const channel = make("select")
	for (let n = 1; n <= 16; n++) {
		const option = make("option", `Channel ${n}`)
		option.value = n
		channel.append(option)
	}
	const channelLabel = make("label", "Channel ")
	channelLabel.append(channel)

	const stop = make("button", "Release notes", "secondary")
	stop.type = "button"
	stop.hidden = !outputs.length

	toolbar.append(startLearning, outputLabel, channelLabel, stop)

	// Active learning banner (shown directly above the SVG during learning)
	const activePanel = make("div", undefined, "learning-banner")
	activePanel.hidden = true
	const bannerTop = make("div", undefined, "learning-banner-top")
	const stepTitle = make("div", undefined, "learning-step-title")
	const stepBadge = make("span", "", "learning-step-badge")
	const stepHeading = make("h3", "")
	stepTitle.append(stepBadge, stepHeading)

	const stepActions = make("div", undefined, "learning-step-actions")
	const source = make("select", undefined, "learning-source")
	source.setAttribute("aria-label", "MIDI input for learning")
	for (const port of inputs) {
		const option = make("option", port.name || port.id)
		option.value = port.id
		source.append(option)
	}
	source.hidden = inputs.length <= 1
	const backStep = make("button", "Back", "secondary")
	backStep.dataset.action = "back-learning"
	const nextStep = make("button", "Next")
	nextStep.dataset.action = "next-learning"
	const skipStep = make("button", "Skip", "secondary")
	skipStep.dataset.action = "skip-learning"
	const cancelLearning = make("button", "Done", "secondary")
	cancelLearning.dataset.action = "stop-learning"
	for (const button of [backStep, nextStep, skipStep, cancelLearning]) { button.type = "button" }
	stepActions.append(source, backStep, nextStep, skipStep, cancelLearning)

	bannerTop.append(stepTitle, stepActions)
	const progressTrack = make("div", undefined, "learning-progress")
	progressTrack.setAttribute("aria-hidden", "true")
	const progressFill = make("span")
	progressTrack.append(progressFill)

	const captureStatus = make("p", "", "learning-feedback")
	captureStatus.setAttribute("role", "status")
	captureStatus.setAttribute("aria-live", "polite")

	activePanel.append(bannerTop, progressTrack, captureStatus)

	// Interactive SVG diagram
	const host = make("div", undefined, "svg-control-host")
	const root = host.attachShadow({ mode: "open" })

	const status = make("p", "Loading interactive diagram…", "control-status")
	status.setAttribute("role", "status")

	// Secondary export & saved mappings drawer (below the SVG, collapsed by default)
	const exportDrawer = make("details", undefined, "learning-export")
	const exportSummary = make("summary", "Learned mappings & export")
	exportDrawer.append(exportSummary)

	const exportActions = make("div", undefined, "control-toolbar")
	const downloadProfile = make("button", "Download profile", "secondary")
	downloadProfile.type = "button"
	downloadProfile.dataset.action = "export-profile"
	const downloadCapture = make("button", "Download observations", "secondary")
	downloadCapture.type = "button"
	downloadCapture.dataset.action = "export-observations"
	const clearSaved = make("button", "Clear saved", "secondary")
	clearSaved.type = "button"
	clearSaved.dataset.action = "clear-learning"
	exportActions.append(downloadProfile, downloadCapture, clearSaved)

	const setupFields = make("div", undefined, "learning-context")
	for (const [field, labelText] of [["mode", "Device mode / preset"], ["firmware", "Firmware"], ["notes", "Setup notes"]]) {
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
	exportDrawer.append(exportActions, setupFields)
	exportDrawer.hidden = learned.size === 0 && observations.length === 0

	container.append(toolbar, activePanel, host, status, exportDrawer)

	let disposed = false, loaded = false, bindings = [], nodes = new Map(), lastOutcome = ""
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

	const reset = () => {
		engine.releaseAll(); engine.values.clear(); engine.receivedNotes.clear()
		for (const node of nodes.values()) {
			node.dataset.active = "false"
			node.classList.remove("activity")
			node.removeAttribute("aria-valuenow")
			node.setAttribute("aria-pressed", "false")
			node.querySelector(".live-value").textContent = ""
		}
	}

	const updateExportDrawer = () => {
		const hasData = learned.size > 0 || observations.length > 0
		exportDrawer.hidden = !hasData || session.active
		clearSaved.hidden = learned.size === 0
		exportSummary.textContent = learned.size ? `Learned mappings & export (${learned.size} saved)` : "Learned mappings & export"
	}

	const persist = () => {
		updateExportDrawer()
		try {
			storage.setItem(storageKey, JSON.stringify(learningRecord(profile, learned, observations, context)))
			return true
		} catch {
			return false
		}
	}

	const applyMapping = (id, mapping) => {
		learned.set(id, mapping)
		const binding = bindings.find(item => item.id === id)
		if (binding) {
			engine.receivedNotes.delete(id)
			Object.assign(binding, surfaceBindings(profile, learned).find(item => item.id === id))
			binding.configure()
			if (!session.active) engine.update(binding, 0, "received")
		}
	}

	const recordResult = (result, skipped) => {
		if (!skipped) applyMapping(result.id, result.candidates.map(candidate => candidate.message))
		observations = [...observations.filter(item => item.id !== result.id), { ...result, capturedAt: new Date().toISOString(), input: { id: source.value, name: inputs.find(port => port.id === source.value)?.name } }]
		const saved = persist()
		if (skipped) lastOutcome = `Skipped ${result.label}.`
		else lastOutcome = `Saved ${result.label} → ${result.candidates.map(c => messageLabel(c.message)).join(", ")}.${saved ? "" : " (Storage unavailable.)"}`
	}

	const renderCapture = () => {
		if (!session.active || !session.current) return
		const currentNode = nodes.get(session.current.id)
		if (currentNode) currentNode.toggleAttribute("data-holding", session.isHolding)
		const detected = [...session.candidates.values()].map(candidate => messageLabel(candidate.message))
		const showNext = !session.isButton || (detected.length > 0 && !session.isHolding)
		nextStep.hidden = !showNext
		nextStep.disabled = detected.length === 0
		if (session.isHolding && detected.length) {
			captureStatus.textContent = `Holding ${detected.join(", ")} — release to continue.`
		} else if (detected.length) {
			captureStatus.textContent = `Detected ${detected.join(", ")} — click Next to save.`
		} else if (session.lastRaw) {
			captureStatus.textContent = `Ignored ${describeMidiMessage(session.lastRaw)} — press the highlighted control or click Skip.`
		} else {
			const prompt = session.isButton ? "Press and release the highlighted button on your device." : "Move the highlighted control, then click Next."
			captureStatus.textContent = lastOutcome ? `${lastOutcome} ${prompt}` : prompt
		}
	}

	const renderWizard = () => {
		host.toggleAttribute("data-guided", session.active)
		for (const [id, node] of nodes) {
			const isTarget = session.active && id === session.current?.id
			node.toggleAttribute("data-learning-target", isTarget)
			node.toggleAttribute("data-holding", isTarget && session.isHolding)
			node.dataset.learned = String(learned.has(id))
		}
		toolbar.hidden = session.active
		activePanel.hidden = !session.active
		startLearning.setAttribute("aria-pressed", String(session.active))
		updateExportDrawer()
		if (session.active && session.current) {
			const verb = session.isButton ? "Press" : "Move"
			stepBadge.textContent = `${session.index + 1} / ${session.steps.length}`
			stepHeading.textContent = `${verb} ${session.current.label}`
			progressFill.style.width = `${(session.index / session.steps.length) * 100}%`
			backStep.disabled = session.index === 0
			renderCapture()
		} else if (session.results.length) {
			const mapped = session.results.filter(item => item.status === "mapped").length
			const skipped = session.results.filter(item => item.status === "skipped").length
			const completed = session.index === session.steps.length && session.steps.length > 0
			status.textContent = completed
				? `Learning complete: ${mapped} mapped${skipped ? `, ${skipped} skipped` : ""}. Play your hardware to test.`
				: `Learning finished: ${mapped} mapped${skipped ? `, ${skipped} skipped` : ""}.`
		}
	}

	startLearning.addEventListener("click", () => {
		reset(); lastOutcome = ""; session.start(); renderWizard()
	})

	const advance = skipped => {
		const result = session.advance([...session.candidates.keys()], skipped)
		if (!result) return
		recordResult(result, skipped)
		renderWizard()
	}

	nextStep.addEventListener("click", () => advance(false))
	skipStep.addEventListener("click", () => advance(true))
	backStep.addEventListener("click", () => { lastOutcome = ""; if (session.back()) renderWizard() })
	cancelLearning.addEventListener("click", () => { session.stop(); renderWizard() })

	clearSaved.addEventListener("click", () => {
		learned.clear()
		observations = []
		try { storage?.removeItem(storageKey) } catch { /* Ignore storage errors. */ }
		const fresh = surfaceBindings(profile, learned)
		for (const binding of bindings) {
			const next = fresh.find(item => item.id === binding.id)
			if (next) { Object.assign(binding, next); binding.configure() }
		}
		reset()
		lastOutcome = ""
		status.textContent = "Cleared saved mappings."
		renderWizard()
	})

	const download = (data, filename) => {
		const blob = new Blob([JSON.stringify(data, null, "\t") + "\n"], { type: "application/json" })
		const url = URL.createObjectURL(blob), anchor = make("a")
		anchor.href = url; anchor.download = filename
		container.append(anchor); anchor.click(); anchor.remove()
		setTimeout(() => URL.revokeObjectURL(url), 1000)
	}
	downloadProfile.addEventListener("click", () => download(learnedProfile(profile, learned, context), `${profile.id}.json`))
	downloadCapture.addEventListener("click", () => download({ ...learningRecord(profile, learned, observations, context), inProgress: session.active ? { id: session.current.id, samples: session.samples, received: session.count } : null }, `${profile.id}-observations.json`))

	channel.addEventListener("change", () => { reset(); engine.channel = Number(channel.value); status.textContent = `Listening on channel ${channel.value}.` })
	output.addEventListener("change", () => { reset(); engine.output = outputs.find(port => port.id === output.value) })
	stop.addEventListener("click", () => { engine.releaseAll(); status.textContent = "Released held notes." })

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
			const sourceText = await drawings.get(url)
			if (disposed) return
			const parsed = new DOMParser().parseFromString(sourceText, "image/svg+xml")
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
				[data-live] .live-hit { fill:#007c80 !important; fill-opacity:.08 !important; stroke:#007c80 !important; stroke-opacity:.45 !important; stroke-width:2px !important; vector-effect:non-scaling-stroke; transition:fill-opacity .12s, stroke-opacity .12s; }
				[data-live]:hover .live-hit, [data-live]:focus-visible .live-hit { stroke-opacity:1 !important; stroke-width:3px !important; fill-opacity:.2 !important; }
				[data-live][aria-disabled=true] { cursor:default; }
				[data-live][aria-disabled=true] .live-hit { fill-opacity:0 !important; stroke-opacity:0 !important; }
				[data-live][data-active=true] .live-hit { fill-opacity:.55 !important; stroke-opacity:1 !important; }
				[data-live].activity .live-hit { fill:#f0a000 !important; fill-opacity:.4 !important; stroke:#a65b00 !important; stroke-opacity:1 !important; }
				:host([data-guided]) [data-live] { cursor:pointer; }
				:host([data-guided]) [data-live] .live-hit { fill:#94a3b8 !important; fill-opacity:.04 !important; stroke:#94a3b8 !important; stroke-opacity:.3 !important; stroke-width:1.5px !important; }
				:host([data-guided]) [data-live][data-learned=true] .live-hit { fill:#16a34a !important; fill-opacity:.14 !important; stroke:#15803d !important; stroke-opacity:.55 !important; stroke-width:2px !important; }
				@keyframes target-pulse { 0%, 100% { fill-opacity:.38; stroke-width:4.5px; } 50% { fill-opacity:.72; stroke-width:7px; } }
				:host([data-guided]) [data-live][data-learning-target] .live-hit,
				:host([data-guided]) [data-live][data-learned=true][data-learning-target] .live-hit { fill:#f59e0b !important; fill-opacity:.5 !important; stroke:#b45309 !important; stroke-opacity:1 !important; stroke-width:5px !important; animation:target-pulse 1.1s ease-in-out infinite; }
				:host([data-guided]) [data-live][data-learning-target][data-holding] .live-hit,
				:host([data-guided]) [data-live][data-learned=true][data-learning-target][data-holding] .live-hit { fill:#16a34a !important; fill-opacity:.65 !important; stroke:#15803d !important; stroke-opacity:1 !important; stroke-width:5px !important; animation:none; }
				@media (prefers-reduced-motion: reduce) { :host([data-guided]) [data-live][data-learning-target] .live-hit { animation:none; } }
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
				node.dataset.learned = String(learned.has(binding.id))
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
					if (!session.active) return false
					const index = session.steps.findIndex(step => step.id === binding.id)
					if (index >= 0) { lastOutcome = ""; session.goTo(index); renderWizard() }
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
					if (event.key === "Escape") { if (session.active) { session.stop(); renderWizard() }; release(); return }
					if ([" ", "Enter"].includes(event.key)) {
						event.preventDefault()
						if (!event.repeat && !chooseLearn() && binding.button) engine.press(binding)
					} else if (!binding.button && ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft", "Home", "End"].includes(event.key)) {
						event.preventDefault()
						if (session.active || !binding.message) return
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
			updateExportDrawer()
			const mapped = bindings.filter(binding => binding.message).length
			status.textContent = `${mapped} mapped controls.${learned.size ? ` ${learned.size} learned.` : ""} ${engine.output ? "Click controls or play your hardware." : "Play your hardware to see live feedback."}`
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
			if (session.active) {
				if (!sourcePort || sourcePort.id === source.value) {
					const outcome = session.receive(data)
					if (outcome.advanced && outcome.result) {
						recordResult(outcome.result, false)
						renderWizard()
					} else if (outcome.handled) {
						renderCapture()
					}
				}
				return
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
