import { decodeMessage } from "./midi-surface.js?v=__BUILD_COMMIT__"
import { DEVICE_PROFILE_EMAIL } from "./midi-connections.js?v=__BUILD_COMMIT__"
import {
	CONNECTION_DIRECTIONS,
	CONTROL_WIDGETS,
	MESSAGE_TYPES,
	SURFACE_ELEMENT_KINDS,
	buildProfile,
	controlsFromObservedEvents,
	defaultDraft,
	draftFromProfile,
	emailSubmission,
	formatProfileJson,
	generatePanelSvg,
	githubIssueSubmission,
	githubPullRequestSubmission,
	profileTargetPaths,
	slugify,
	uniqueId,
	validateDraft
} from "./device-editor.js?v=__BUILD_COMMIT__"

const DRAFT_STORAGE_KEY = "midi-device-editor-draft-v1"
const SVG_NS = "http://www.w3.org/2000/svg"
const TABS = [
	{ id: "basics", label: "1. Basics & ports" },
	{ id: "hardware", label: "2. Hardware & docs" },
	{ id: "controls", label: "3. MIDI controls" },
	{ id: "panel", label: "4. Panel layout" },
	{ id: "submit", label: "5. Review & submit" }
]

const el = (tag, text, className) => {
	const node = document.createElement(tag)
	if (text !== undefined) node.textContent = text
	if (className) node.className = className
	return node
}

const svgEl = (tag, attrs = {}) => {
	const node = document.createElementNS(SVG_NS, tag)
	for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
	return node
}

function downloadFile(filename, content, mimeType) {
	const blob = new Blob([content], { type: mimeType })
	const url = URL.createObjectURL(blob)
	const link = document.createElement("a")
	link.href = url
	link.download = filename
	document.body.append(link)
	link.click()
	link.remove()
	setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function copyText(text, statusNode, fallbackTextarea) {
	statusNode.hidden = false
	try {
		await navigator.clipboard.writeText(text)
		if (fallbackTextarea) fallbackTextarea.hidden = true
		return true
	} catch {
		if (fallbackTextarea) {
			fallbackTextarea.value = text
			fallbackTextarea.hidden = false
			fallbackTextarea.focus()
			fallbackTextarea.select()
		}
		return false
	}
}

export function createDeviceEditor({
	container,
	getManufacturers = () => [],
	getCatalogueDevices = () => [],
	getObservedEvents = () => [],
	onClose = () => {}
}) {
	let state = loadSavedDraft() || defaultDraft()
	let activeTab = "basics"
	let selectedElementIndex = -1
	let manualId = Boolean(state.id)
	let manualModelSlug = Boolean(state.modelSlug)
	let manualManufacturerSlug = Boolean(state.manufacturerSlug)
	let liveCaptureMode = false // true = auto-add/update controls from incoming MIDI
	let learningControlIndex = -1 // >= 0 = learn next MIDI message into this control
	let boundPortIds = null // null = listen to all ports; Set = only these input port IDs
	let boundPortSummary = ""
	let statusBannerText = ""
	let statusBannerKind = ""

	const root = el("div", undefined, "device-editor")
	container.replaceChildren(root)

	function loadSavedDraft() {
		try {
			const raw = localStorage.getItem(DRAFT_STORAGE_KEY)
			if (!raw) return null
			const parsed = JSON.parse(raw)
			if (!parsed || typeof parsed !== "object") return null
			return { ...defaultDraft(), ...parsed }
		} catch {
			return null
		}
	}

	function saveDraft() {
		try {
			localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(state))
		} catch {
			/* Storage may be unavailable. */
		}
	}

	function setBanner(text, kind = "info") {
		statusBannerText = text
		statusBannerKind = kind
		const banner = root.querySelector(".editor-feedback")
		if (!banner) return
		banner.textContent = text
		banner.hidden = !text
		banner.dataset.kind = kind
	}

	function syncAutoSlugs() {
		if (!manualManufacturerSlug) state.manufacturerSlug = slugify(state.manufacturer)
		if (!manualModelSlug) {
			const mfg = slugify(state.manufacturerSlug || state.manufacturer)
			const raw = slugify(state.name)
			state.modelSlug = mfg && raw.startsWith(`${mfg}-`) && raw.length > mfg.length + 1
				? raw.slice(mfg.length + 1)
				: raw
		}
		if (!manualId) {
			const paths = profileTargetPaths({ ...state, id: "" })
			state.id = paths.id
			if (!state.ids.length || state.ids.length === 1) state.ids = state.id ? [state.id] : []
		}
	}

	function renderHeader() {
		const header = el("div", undefined, "editor-header")
		const titleWrap = el("div")
		const heading = el("h2", "Device profile editor", "section-title")
		heading.id = "device-editor-heading"
		const subtitle = el("p", "Create a complete, schema-valid MIDI device profile and submit it via GitHub Pull Request or email.", "section-intro")
		titleWrap.append(heading, subtitle)

		const actions = el("div", undefined, "editor-header-actions")

		// Load existing device selector
		const templateSelect = el("select", undefined, "editor-template-select")
		templateSelect.setAttribute("aria-label", "Start from an existing device")
		const defaultOpt = el("option", "Start from existing device…")
		defaultOpt.value = ""
		templateSelect.append(defaultOpt)
		for (const [id, { profile, devicePath }] of getCatalogueDevices()) {
			const opt = el("option", profile.name)
			opt.value = id
			opt.dataset.path = devicePath
			templateSelect.append(opt)
		}
		templateSelect.addEventListener("change", () => {
			const chosen = getCatalogueDevices().find(([id]) => id === templateSelect.value)
			if (!chosen) return
			const [, { profile, devicePath }] = chosen
			state = draftFromProfile(profile, { devicePath })
			manualId = manualModelSlug = manualManufacturerSlug = true
			selectedElementIndex = state.surface.elements.length ? 0 : -1
			saveDraft()
			setBanner(`Loaded "${profile.name}" as a starting template. Edit the fields below to create a new profile or update it.`)
			render()
		})

		// Import JSON file
		const fileInput = el("input")
		fileInput.type = "file"
		fileInput.accept = ".json,application/json"
		fileInput.hidden = true
		fileInput.addEventListener("change", async () => {
			const file = fileInput.files?.[0]
			if (!file) return
			try {
				const parsed = JSON.parse(await file.text())
				state = draftFromProfile(parsed)
				manualId = Boolean(state.id)
				manualModelSlug = Boolean(state.modelSlug)
				manualManufacturerSlug = Boolean(state.manufacturerSlug)
				selectedElementIndex = state.surface.elements.length ? 0 : -1
				saveDraft()
				setBanner(`Imported "${file.name}".`)
				render()
			} catch (error) {
				setBanner(`Could not import JSON: ${error.message}`, "error")
			} finally {
				fileInput.value = ""
			}
		})
		const importBtn = el("button", "Import JSON", "secondary")
		importBtn.type = "button"
		importBtn.addEventListener("click", () => fileInput.click())

		const resetBtn = el("button", "Reset draft", "secondary")
		resetBtn.type = "button"
		resetBtn.addEventListener("click", () => {
			state = defaultDraft()
			manualId = manualModelSlug = manualManufacturerSlug = false
			selectedElementIndex = -1
			liveCaptureMode = false
			learningControlIndex = -1
			boundPortIds = null
			boundPortSummary = ""
			saveDraft()
			setBanner("Draft cleared.")
			render()
		})

		const closeBtn = el("button", "Close editor", "secondary")
		closeBtn.type = "button"
		closeBtn.dataset.action = "close-editor"
		closeBtn.addEventListener("click", () => {
			liveCaptureMode = false
			learningControlIndex = -1
			onClose()
		})

		actions.append(templateSelect, fileInput, importBtn, resetBtn, closeBtn)
		header.append(titleWrap, actions)
		return header
	}

	function renderTabs(validation) {
		const nav = el("div", undefined, "editor-tabs")
		nav.setAttribute("role", "tablist")
		nav.setAttribute("aria-label", "Device editor sections")
		const counts = {
			controls: state.controls.length,
			panel: state.surface.elements.length,
			submit: validation.errors.length
		}
		for (const tab of TABS) {
			const btn = el("button", undefined, "editor-tab")
			btn.type = "button"
			btn.setAttribute("role", "tab")
			btn.dataset.tab = tab.id
			btn.setAttribute("aria-selected", String(activeTab === tab.id))
			btn.append(document.createTextNode(tab.label))
			if (tab.id === "controls" && counts.controls) {
				btn.append(el("span", String(counts.controls), "editor-badge"))
			} else if (tab.id === "panel" && counts.panel) {
				btn.append(el("span", String(counts.panel), "editor-badge"))
			} else if (tab.id === "submit") {
				const badge = el("span", validation.valid ? "✓" : String(counts.submit), validation.valid ? "editor-badge is-valid" : "editor-badge is-error")
				btn.append(badge)
			}
			btn.addEventListener("click", () => {
				activeTab = tab.id
				render()
			})
			nav.append(btn)
		}
		return nav
	}

	function field(labelText, controlNode, hintText) {
		const wrap = el("label", undefined, "editor-field")
		wrap.append(el("span", labelText, "editor-field-label"), controlNode)
		if (hintText) wrap.append(el("span", hintText, "editor-field-hint"))
		return wrap
	}

	function renderBasicsTab(validation) {
		const panel = el("div", undefined, "editor-panel")
		if (boundPortSummary) {
			const ctx = el("div", undefined, "editor-context-bar")
			ctx.append(el("span", `Connected device: ${boundPortSummary}`))
			const importEventsBtn = el("button", "Import observed MIDI controls", "secondary")
			importEventsBtn.type = "button"
			importEventsBtn.addEventListener("click", () => importObservedControls())
			ctx.append(importEventsBtn)
			panel.append(ctx)
		}

		const grid = el("div", undefined, "editor-grid")

		const nameInput = el("input")
		nameInput.name = "device-name"
		nameInput.required = true
		nameInput.placeholder = "e.g. Korg minilogue, Novation Launchkey 37"
		nameInput.value = state.name
		nameInput.addEventListener("input", () => {
			state.name = nameInput.value
			syncAutoSlugs()
			saveDraft()
			refreshDerivedBasics(panel)
		})

		const mfgListId = "editor-manufacturers-list"
		const mfgList = el("datalist")
		mfgList.id = mfgListId
		for (const item of getManufacturers()) {
			const opt = el("option")
			opt.value = item.name
			mfgList.append(opt)
		}
		const mfgInput = el("input")
		mfgInput.name = "manufacturer"
		mfgInput.setAttribute("list", mfgListId)
		mfgInput.placeholder = "e.g. Korg, Roland, Akai"
		mfgInput.value = state.manufacturer
		mfgInput.addEventListener("input", () => {
			state.manufacturer = mfgInput.value
			syncAutoSlugs()
			saveDraft()
			refreshDerivedBasics(panel)
		})

		const idInput = el("input")
		idInput.name = "profile-id"
		idInput.placeholder = "e.g. korg-minilogue"
		idInput.value = state.id
		idInput.addEventListener("input", () => {
			manualId = Boolean(idInput.value.trim())
			state.id = idInput.value
			saveDraft()
			refreshDerivedBasics(panel)
		})

		const mfgSlugInput = el("input")
		mfgSlugInput.name = "manufacturer-slug"
		mfgSlugInput.placeholder = "e.g. korg"
		mfgSlugInput.value = state.manufacturerSlug
		mfgSlugInput.addEventListener("input", () => {
			manualManufacturerSlug = Boolean(mfgSlugInput.value.trim())
			state.manufacturerSlug = mfgSlugInput.value
			saveDraft()
			refreshDerivedBasics(panel)
		})

		const modelSlugInput = el("input")
		modelSlugInput.name = "model-slug"
		modelSlugInput.placeholder = "e.g. minilogue"
		modelSlugInput.value = state.modelSlug
		modelSlugInput.addEventListener("input", () => {
			manualModelSlug = Boolean(modelSlugInput.value.trim())
			state.modelSlug = modelSlugInput.value
			saveDraft()
			refreshDerivedBasics(panel)
		})

		const firmwareInput = el("input")
		firmwareInput.name = "firmware"
		firmwareInput.placeholder = "e.g. v2.01 (optional)"
		firmwareInput.value = state.firmware
		firmwareInput.addEventListener("input", () => {
			state.firmware = firmwareInput.value
			saveDraft()
		})

		const productUrlInput = el("input")
		productUrlInput.type = "url"
		productUrlInput.name = "product-url"
		productUrlInput.placeholder = "https://..."
		productUrlInput.value = state.productUrl
		productUrlInput.addEventListener("input", () => {
			state.productUrl = productUrlInput.value
			saveDraft()
		})

		const mfgUrlInput = el("input")
		mfgUrlInput.type = "url"
		mfgUrlInput.name = "manufacturer-url"
		mfgUrlInput.placeholder = "https://..."
		mfgUrlInput.value = state.manufacturerUrl
		mfgUrlInput.addEventListener("input", () => {
			state.manufacturerUrl = mfgUrlInput.value
			saveDraft()
		})

		grid.append(
			field("Device name *", nameInput, "Full product name including generation or size."),
			field("Manufacturer", mfgInput, "Choose from the MIDI registry or enter a new company."),
			field("Profile ID *", idInput, "Lowercase kebab-case filename ID (e.g. roland-tr-8s)."),
			field("Firmware / revision", firmwareInput, "Helpful when MIDI behaviour depends on firmware."),
			field("Manufacturer folder", mfgSlugInput, "Folder under devices/ (auto-filled)."),
			field("Model folder", modelSlugInput, "Model subfolder (auto-filled)."),
			field("Product page URL", productUrlInput, "Official product page (optional)."),
			field("Manufacturer website", mfgUrlInput, "Official company URL (optional).")
		)

		const descInput = el("textarea")
		descInput.name = "description"
		descInput.rows = 2
		descInput.placeholder = "Short summary of what this instrument or controller is."
		descInput.value = state.description
		descInput.addEventListener("input", () => {
			state.description = descInput.value
			saveDraft()
		})

		const portNamesInput = el("textarea")
		portNamesInput.name = "port-names"
		portNamesInput.rows = 3
		portNamesInput.placeholder = "One exact Web MIDI port name per line (e.g. MPK mini 3)"
		portNamesInput.value = state.portNames.join("\n")
		portNamesInput.addEventListener("input", () => {
			state.portNames = portNamesInput.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
			saveDraft()
		})

		const idsInput = el("textarea")
		idsInput.name = "midi-ids"
		idsInput.rows = 2
		idsInput.placeholder = "Stable application IDs, one per line (defaults to Profile ID)"
		idsInput.value = state.ids.join("\n")
		idsInput.addEventListener("input", () => {
			state.ids = idsInput.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
			saveDraft()
		})

		const noticeInput = el("textarea")
		noticeInput.name = "notice"
		noticeInput.rows = 3
		noticeInput.placeholder = "MIDI channel setup, required device modes, USB/DIN routing notes, or known limits."
		noticeInput.value = state.notice
		noticeInput.addEventListener("input", () => {
			state.notice = noticeInput.value
			saveDraft()
		})

		const notesInput = el("textarea")
		notesInput.name = "contributor-notes"
		notesInput.rows = 2
		notesInput.placeholder = "Extra notes for maintainers (OS, USB/DIN interface used, how mappings were verified)."
		notesInput.value = state.contributorNotes
		notesInput.addEventListener("input", () => {
			state.contributorNotes = notesInput.value
			saveDraft()
		})

		const targetPreview = el("p", `Target repository file: ${validation.paths.profilePath}`, "editor-path-preview")
		targetPreview.dataset.role = "target-path"

		panel.append(
			mfgList,
			grid,
			targetPreview,
			field("Description", descInput),
			el("div", undefined, "editor-grid-2"),
			field("Setup notice", noticeInput),
			field("Notes for maintainers (included in PR / email, not in profile JSON)", notesInput)
		)
		const twoCol = panel.querySelector(".editor-grid-2")
		twoCol.append(
			field("Web MIDI port names (one per line)", portNamesInput, "Exact port names reported by the OS/browser."),
			field("Stable MIDI IDs (one per line)", idsInput, "Defaults to the Profile ID.")
		)
		return panel
	}

	function refreshDerivedBasics(panel) {
		const paths = profileTargetPaths(state)
		const idInput = panel.querySelector('input[name="profile-id"]')
		const mfgSlugInput = panel.querySelector('input[name="manufacturer-slug"]')
		const modelSlugInput = panel.querySelector('input[name="model-slug"]')
		const idsInput = panel.querySelector('textarea[name="midi-ids"]')
		const targetPreview = panel.querySelector('[data-role="target-path"]')
		if (idInput && !manualId) idInput.value = state.id
		if (mfgSlugInput && !manualManufacturerSlug) mfgSlugInput.value = state.manufacturerSlug
		if (modelSlugInput && !manualModelSlug) modelSlugInput.value = state.modelSlug
		if (idsInput && !manualId) idsInput.value = state.ids.join("\n")
		if (targetPreview) targetPreview.textContent = `Target repository file: ${paths.profilePath}`
	}

	function renderHardwareTab() {
		const panel = el("div", undefined, "editor-panel")

		const abilitiesInput = el("textarea")
		abilitiesInput.rows = 4
		abilitiesInput.placeholder = "One capability per line, e.g.\nVelocity-sensitive 25-key keyboard\n8 assignable knobs\nUSB bus-powered"
		abilitiesInput.value = state.abilities.join("\n")
		abilitiesInput.addEventListener("input", () => {
			state.abilities = abilitiesInput.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
			saveDraft()
		})

		const hwControlsInput = el("textarea")
		hwControlsInput.rows = 4
		hwControlsInput.placeholder = "One physical control group per line, e.g.\n25 mini keys\n8 backlit velocity pads\nPitch / modulation joystick"
		hwControlsInput.value = state.hardwareControls.join("\n")
		hwControlsInput.addEventListener("input", () => {
			state.hardwareControls = hwControlsInput.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
			saveDraft()
		})

		const listsGrid = el("div", undefined, "editor-grid-2")
		listsGrid.append(
			field("Capabilities / abilities (one per line)", abilitiesInput),
			field("Physical hardware controls (one per line)", hwControlsInput)
		)
		panel.append(listsGrid)

		// Physical Connections
		const connSection = el("div", undefined, "editor-subsection")
		const connHead = el("div", undefined, "editor-subhead")
		connHead.append(el("h3", "Physical connections"))
		const addConnBtn = el("button", "+ Add connection", "secondary")
		addConnBtn.type = "button"
		addConnBtn.addEventListener("click", () => {
			state.connections.push({ label: "USB MIDI", connector: "USB-C", direction: "bidirectional", location: "Rear panel" })
			saveDraft()
			render()
		})
		connHead.append(addConnBtn)
		connSection.append(connHead)

		if (!state.connections.length) {
			connSection.append(el("p", "No physical ports listed yet (USB, 5-pin DIN, 3.5mm TRS MIDI, Sustain pedal, CV/Gate, etc.).", "editor-muted"))
		} else {
			for (const [index, conn] of state.connections.entries()) {
				const row = el("div", undefined, "editor-row-grid")
				const labelIn = el("input")
				labelIn.placeholder = "Label (e.g. MIDI Out)"
				labelIn.value = conn.label
				labelIn.addEventListener("input", () => { conn.label = labelIn.value; saveDraft() })

				const connectorIn = el("input")
				connectorIn.placeholder = "Connector (e.g. 5-pin DIN, USB-B)"
				connectorIn.value = conn.connector
				connectorIn.addEventListener("input", () => { conn.connector = connectorIn.value; saveDraft() })

				const dirSelect = el("select")
				for (const dir of CONNECTION_DIRECTIONS) {
					const opt = el("option", dir)
					opt.value = dir
					dirSelect.append(opt)
				}
				dirSelect.value = conn.direction || "bidirectional"
				dirSelect.addEventListener("change", () => { conn.direction = dirSelect.value; saveDraft() })

				const locIn = el("input")
				locIn.placeholder = "Location (e.g. Rear panel)"
				locIn.value = conn.location
				locIn.addEventListener("input", () => { conn.location = locIn.value; saveDraft() })

				const removeBtn = el("button", "Remove", "secondary")
				removeBtn.type = "button"
				removeBtn.addEventListener("click", () => {
					state.connections.splice(index, 1)
					saveDraft()
					render()
				})
				row.append(labelIn, connectorIn, dirSelect, locIn, removeBtn)
				connSection.append(row)
			}
		}
		panel.append(connSection)

		// Documentation links
		const docSection = el("div", undefined, "editor-subsection")
		const docHead = el("div", undefined, "editor-subhead")
		docHead.append(el("h3", "Manuals & MIDI implementation charts"))
		const addDocBtn = el("button", "+ Add documentation link", "secondary")
		addDocBtn.type = "button"
		addDocBtn.addEventListener("click", () => {
			state.documentation.push({ title: "", url: "" })
			saveDraft()
			render()
		})
		docHead.append(addDocBtn)
		docSection.append(docHead)

		if (!state.documentation.length) {
			docSection.append(el("p", "Add links to official user manuals or MIDI implementation charts so maintainers can verify mappings.", "editor-muted"))
		} else {
			for (const [index, doc] of state.documentation.entries()) {
				const row = el("div", undefined, "editor-row-grid-3")
				const titleIn = el("input")
				titleIn.placeholder = "Document title (e.g. Owner's Manual)"
				titleIn.value = doc.title
				titleIn.addEventListener("input", () => { doc.title = titleIn.value; saveDraft() })

				const urlIn = el("input")
				urlIn.type = "url"
				urlIn.placeholder = "https://..."
				urlIn.value = doc.url
				urlIn.addEventListener("input", () => { doc.url = urlIn.value; saveDraft() })

				const removeBtn = el("button", "Remove", "secondary")
				removeBtn.type = "button"
				removeBtn.addEventListener("click", () => {
					state.documentation.splice(index, 1)
					saveDraft()
					render()
				})
				row.append(titleIn, urlIn, removeBtn)
				docSection.append(row)
			}
		}
		panel.append(docSection)

		// Control Modes
		const modeSection = el("div", undefined, "editor-subsection")
		const modeHead = el("div", undefined, "editor-subhead")
		modeHead.append(el("h3", "Control modes (optional)"))
		const addModeBtn = el("button", "+ Add mode", "secondary")
		addModeBtn.type = "button"
		addModeBtn.addEventListener("click", () => {
			state.modes.push({ id: "", label: "", cc: "" })
			saveDraft()
			render()
		})
		modeHead.append(addModeBtn)
		modeSection.append(modeHead)

		if (!state.modes.length) {
			modeSection.append(el("p", "Use modes if the device switches between different banks or CC sets.", "editor-muted"))
		} else {
			for (const [index, mode] of state.modes.entries()) {
				const row = el("div", undefined, "editor-row-grid-4")
				const idIn = el("input")
				idIn.placeholder = "Mode ID (e.g. bank-a)"
				idIn.value = mode.id
				idIn.addEventListener("input", () => { mode.id = idIn.value; saveDraft() })

				const labelIn = el("input")
				labelIn.placeholder = "Label (e.g. Bank A)"
				labelIn.value = mode.label
				labelIn.addEventListener("input", () => { mode.label = labelIn.value; saveDraft() })

				const ccIn = el("input")
				ccIn.placeholder = "CC numbers (e.g. 1, 7, 74)"
				ccIn.value = mode.cc
				ccIn.addEventListener("input", () => { mode.cc = ccIn.value; saveDraft() })

				const removeBtn = el("button", "Remove", "secondary")
				removeBtn.type = "button"
				removeBtn.addEventListener("click", () => {
					state.modes.splice(index, 1)
					saveDraft()
					render()
				})
				row.append(idIn, labelIn, ccIn, removeBtn)
				modeSection.append(row)
			}
		}
		panel.append(modeSection)
		return panel
	}

	function importObservedControls() {
		const rawEvents = getObservedEvents(boundPortIds)
		const imported = controlsFromObservedEvents(rawEvents)
		if (!imported.length) {
			setBanner("No MIDI events observed yet. Turn on detection and move knobs or press pads on your device first.", "warning")
			return
		}
		const usedIds = new Set(state.controls.map((c) => c.id))
		const existingKeys = new Set(state.controls.map((c) => `${c.messageType}:${c.channel || ""}:${c.number ?? ""}`))
		let added = 0
		for (const item of imported) {
			const key = `${item.messageType}:${item.channel || ""}:${item.number ?? ""}`
			if (existingKeys.has(key)) continue
			item.id = uniqueId(item.id, usedIds)
			state.controls.push(item)
			existingKeys.add(key)
			added++
		}
		saveDraft()
		setBanner(added
			? `Imported ${added} new ${added === 1 ? "control" : "controls"} from observed MIDI events.`
			: "All observed MIDI controls are already in the editor.")
		render()
	}

	function renderControlsTab() {
		const panel = el("div", undefined, "editor-panel")
		const toolbar = el("div", undefined, "control-toolbar")

		const addBtn = el("button", "+ Add control")
		addBtn.type = "button"
		addBtn.addEventListener("click", () => {
			const used = new Set(state.controls.map((c) => c.id))
			const id = uniqueId(`control-${state.controls.length + 1}`, used)
			state.controls.push({
				id,
				label: `Control ${state.controls.length + 1}`,
				widget: "slider",
				messageType: "cc",
				number: 1,
				channel: "",
				value: "",
				sysexBytes: "",
				min: 0,
				max: 127,
				step: 1,
				default: "",
				momentary: false,
				options: []
			})
			saveDraft()
			render()
		})

		const captureBtn = el("button", liveCaptureMode ? "Stop live MIDI capture" : "Capture controls live from MIDI", liveCaptureMode ? "" : "secondary")
		captureBtn.type = "button"
		captureBtn.setAttribute("aria-pressed", String(liveCaptureMode))
		captureBtn.addEventListener("click", () => {
			liveCaptureMode = !liveCaptureMode
			learningControlIndex = -1
			setBanner(liveCaptureMode
				? "Live MIDI capture is on. Turn knobs, move faders, or press pads on your device to add controls automatically."
				: "Live MIDI capture stopped.")
			render()
		})

		const importObsBtn = el("button", "Import from event log", "secondary")
		importObsBtn.type = "button"
		importObsBtn.addEventListener("click", () => importObservedControls())

		toolbar.append(addBtn, captureBtn, importObsBtn)
		panel.append(toolbar)

		if (!state.controls.length) {
			panel.append(el("p", "No MIDI controls defined yet. Click '+ Add control' to enter mappings manually, or use 'Capture controls live from MIDI' while moving controls on your connected device.", "editor-muted"))
			return panel
		}

		for (const [index, ctrl] of state.controls.entries()) {
			const card = el("div", undefined, learningControlIndex === index ? "editor-control-card is-learning" : "editor-control-card")

			const topRow = el("div", undefined, "editor-control-grid")

			const labelIn = el("input")
			labelIn.placeholder = "Control label (e.g. Filter cutoff)"
			labelIn.value = ctrl.label
			labelIn.addEventListener("input", () => {
				const prevAuto = slugify(ctrl.label)
				ctrl.label = labelIn.value
				if (!ctrl.id || ctrl.id === prevAuto) {
					const used = new Set(state.controls.filter((_, i) => i !== index).map((c) => c.id))
					ctrl.id = uniqueId(ctrl.label || `control-${index + 1}`, used)
					idIn.value = ctrl.id
				}
				saveDraft()
			})

			const idIn = el("input")
			idIn.placeholder = "Control ID (e.g. cutoff)"
			idIn.value = ctrl.id
			idIn.addEventListener("input", () => { ctrl.id = idIn.value; saveDraft() })

			const typeSel = el("select")
			for (const t of MESSAGE_TYPES) {
				const opt = el("option", t)
				opt.value = t
				typeSel.append(opt)
			}
			typeSel.value = ctrl.messageType || "cc"
			typeSel.addEventListener("change", () => {
				ctrl.messageType = typeSel.value
				if (ctrl.messageType === "pitchBend") ctrl.max = 16383
				else if (ctrl.max === 16383) ctrl.max = 127
				saveDraft()
				render()
			})

			const widgetSel = el("select")
			for (const w of CONTROL_WIDGETS) {
				const opt = el("option", w)
				opt.value = w
				widgetSel.append(opt)
			}
			widgetSel.value = ctrl.widget || "slider"
			widgetSel.addEventListener("change", () => {
				ctrl.widget = widgetSel.value
				if (ctrl.widget === "select" && !ctrl.options?.length) ctrl.options = [{ label: "Option 1", value: 0 }]
				saveDraft()
				render()
			})

			topRow.append(
				field("Label", labelIn),
				field("ID", idIn),
				field("Message", typeSel),
				field("Widget", widgetSel)
			)

			const bottomRow = el("div", undefined, "editor-control-grid")

			if (ctrl.messageType === "cc" || ctrl.messageType === "note") {
				const numIn = el("input")
				numIn.type = "number"
				numIn.min = "0"
				numIn.max = "127"
				numIn.value = ctrl.number
				numIn.addEventListener("input", () => { ctrl.number = numIn.value; saveDraft() })
				bottomRow.append(field(ctrl.messageType === "cc" ? "CC # (0–127)" : "Note # (0–127)", numIn))
			} else if (ctrl.messageType === "sysex") {
				const sysexIn = el("input")
				sysexIn.placeholder = "F0 7E 7F value F7"
				sysexIn.value = ctrl.sysexBytes
				sysexIn.addEventListener("input", () => { ctrl.sysexBytes = sysexIn.value; saveDraft() })
				bottomRow.append(field("SysEx hex bytes", sysexIn))
			} else if (ctrl.messageType === "programChange") {
				const valIn = el("input")
				valIn.type = "number"
				valIn.min = "0"
				valIn.max = "127"
				valIn.placeholder = "0–127"
				valIn.value = ctrl.value
				valIn.addEventListener("input", () => { ctrl.value = valIn.value; saveDraft() })
				bottomRow.append(field("Program # (optional)", valIn))
			}

			const chIn = el("input")
			chIn.type = "number"
			chIn.min = "1"
			chIn.max = "16"
			chIn.placeholder = "Any"
			chIn.value = ctrl.channel
			chIn.addEventListener("input", () => { ctrl.channel = chIn.value; saveDraft() })

			const minIn = el("input")
			minIn.type = "number"
			minIn.min = "0"
			minIn.max = "16383"
			minIn.value = ctrl.min
			minIn.addEventListener("input", () => { ctrl.min = minIn.value; saveDraft() })

			const maxIn = el("input")
			maxIn.type = "number"
			maxIn.min = "0"
			maxIn.max = "16383"
			maxIn.value = ctrl.max
			maxIn.addEventListener("input", () => { ctrl.max = maxIn.value; saveDraft() })

			bottomRow.append(
				field("Channel (1–16)", chIn),
				field("Min", minIn),
				field("Max", maxIn)
			)

			const rowActions = el("div", undefined, "editor-control-actions")
			const momentaryLabel = el("label", undefined, "editor-checkbox")
			const momentaryIn = el("input")
			momentaryIn.type = "checkbox"
			momentaryIn.checked = Boolean(ctrl.momentary)
			momentaryIn.addEventListener("change", () => { ctrl.momentary = momentaryIn.checked; saveDraft() })
			momentaryLabel.append(momentaryIn, el("span", "Momentary"))

			const learnBtn = el("button", learningControlIndex === index ? "Listening… (cancel)" : "MIDI learn", learningControlIndex === index ? "" : "secondary")
			learnBtn.type = "button"
			learnBtn.addEventListener("click", () => {
				liveCaptureMode = false
				learningControlIndex = learningControlIndex === index ? -1 : index
				setBanner(learningControlIndex === index
					? `Move or press "${ctrl.label || ctrl.id}" on your connected MIDI device…`
					: "MIDI learn cancelled.")
				render()
			})

			const removeBtn = el("button", "Remove", "secondary")
			removeBtn.type = "button"
			removeBtn.addEventListener("click", () => {
				if (learningControlIndex === index) learningControlIndex = -1
				state.controls.splice(index, 1)
				saveDraft()
				render()
			})

			rowActions.append(momentaryLabel, learnBtn, removeBtn)
			card.append(topRow, bottomRow)

			if (ctrl.widget === "select") {
				const optWrap = el("div", undefined, "editor-select-options")
				const optHead = el("div", undefined, "editor-subhead")
				optHead.append(el("span", "Select options"))
				const addOptBtn = el("button", "+ Add option", "secondary")
				addOptBtn.type = "button"
				addOptBtn.addEventListener("click", () => {
					ctrl.options ??= []
					ctrl.options.push({ label: `Option ${ctrl.options.length + 1}`, value: ctrl.options.length })
					saveDraft()
					render()
				})
				optHead.append(addOptBtn)
				optWrap.append(optHead)
				for (const [optIndex, opt] of (ctrl.options ?? []).entries()) {
					const optRow = el("div", undefined, "editor-row-grid-3")
					const optLabel = el("input")
					optLabel.placeholder = "Option label"
					optLabel.value = opt.label
					optLabel.addEventListener("input", () => { opt.label = optLabel.value; saveDraft() })
					const optVal = el("input")
					optVal.type = "number"
					optVal.min = "0"
					optVal.max = "16383"
					optVal.value = opt.value
					optVal.addEventListener("input", () => { opt.value = optVal.value; saveDraft() })
					const delOpt = el("button", "×", "secondary")
					delOpt.type = "button"
					delOpt.setAttribute("aria-label", "Remove option")
					delOpt.addEventListener("click", () => {
						ctrl.options.splice(optIndex, 1)
						saveDraft()
						render()
					})
					optRow.append(optLabel, optVal, delOpt)
					optWrap.append(optRow)
				}
				card.append(optWrap)
			}

			card.append(rowActions)
			panel.append(card)
		}
		return panel
	}

	function addSurfacePreset(preset) {
		const used = new Set(state.surface.elements.map((item) => item.id))
		const push = (item) => {
			state.surface.elements.push({
				id: uniqueId(item.id, used),
				label: item.label,
				kind: item.kind,
				control: item.control || "",
				x: Math.round(item.x * 100) / 100,
				y: Math.round(item.y * 100) / 100,
				width: Math.round(item.width * 100) / 100,
				height: Math.round(item.height * 100) / 100,
				dark: Boolean(item.dark),
				learnable: true
			})
		}
		if (preset === "single") {
			push({ id: `element-${state.surface.elements.length + 1}`, label: `Control ${state.surface.elements.length + 1}`, kind: "knob", x: 10, y: 15, width: 10, height: 20 })
		} else if (preset === "knobs-8") {
			for (let i = 0; i < 8; i++) push({ id: `knob-${i + 1}`, label: `Knob ${i + 1}`, kind: "knob", x: 6 + i * 11, y: 12, width: 9, height: 18 })
		} else if (preset === "faders-8") {
			for (let i = 0; i < 8; i++) push({ id: `fader-${i + 1}`, label: `Fader ${i + 1}`, kind: "fader", x: 6 + i * 11, y: 38, width: 8, height: 48 })
		} else if (preset === "pads-4x4") {
			for (let row = 0; row < 4; row++) {
				for (let col = 0; col < 4; col++) {
					const n = row * 4 + col + 1
					push({ id: `pad-${n}`, label: `Pad ${n}`, kind: "pad", x: 8 + col * 14, y: 14 + row * 19, width: 12, height: 16 })
				}
			}
		} else if (preset === "keys-25") {
			const whites = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 17, 19, 21, 23, 24]
			const blacks = [[1, 0], [3, 1], [6, 3], [8, 4], [10, 5], [13, 7], [15, 8], [18, 10], [20, 11], [22, 12]]
			const w = 88 / whites.length
			whites.forEach((semi, idx) => push({ id: `key-${48 + semi}`, label: `Key ${48 + semi}`, kind: "key", x: 6 + idx * w, y: 52, width: w - 0.3, height: 42 }))
			blacks.forEach(([semi, whiteIdx]) => push({ id: `key-${48 + semi}`, label: `Key ${48 + semi}`, kind: "key", dark: true, x: 6 + (whiteIdx + 0.65) * w, y: 52, width: w * 0.68, height: 25 }))
		} else if (preset === "from-controls") {
			const linked = new Set(state.surface.elements.map((e) => e.control).filter(Boolean))
			const unlinked = state.controls.filter((c) => c.id && !linked.has(c.id))
			if (!unlinked.length) {
				setBanner("All defined controls are already placed on the panel.", "warning")
				return
			}
			const cols = Math.min(8, Math.max(1, unlinked.length))
			const cellW = 88 / cols
			const rows = Math.ceil(unlinked.length / cols)
			const cellH = Math.min(24, 80 / rows)
			unlinked.forEach((ctrl, idx) => {
				const col = idx % cols
				const row = Math.floor(idx / cols)
				const kind = ctrl.widget === "button" || ctrl.widget === "toggle" ? "pad" : "knob"
				push({
					id: ctrl.id,
					label: ctrl.label || ctrl.id,
					kind,
					control: ctrl.id,
					x: 6 + col * cellW,
					y: 10 + row * (cellH + 3),
					width: Math.max(6, cellW - 2),
					height: Math.max(8, cellH - 2)
				})
			})
		}
		selectedElementIndex = state.surface.elements.length - 1
		saveDraft()
		render()
	}

	function renderPanelTab() {
		const panel = el("div", undefined, "editor-panel")

		const sizeBar = el("div", undefined, "control-toolbar")
		const wIn = el("input")
		wIn.type = "number"
		wIn.min = "100"
		wIn.max = "8192"
		wIn.value = state.surface.width
		wIn.style.width = "6rem"
		wIn.addEventListener("change", () => { state.surface.width = Math.max(100, Math.min(8192, Number(wIn.value) || 800)); saveDraft(); render() })

		const hIn = el("input")
		hIn.type = "number"
		hIn.min = "100"
		hIn.max = "8192"
		hIn.value = state.surface.height
		hIn.style.width = "6rem"
		hIn.addEventListener("change", () => { state.surface.height = Math.max(100, Math.min(8192, Number(hIn.value) || 400)); saveDraft(); render() })

		const wLabel = el("label", "Width ")
		wLabel.append(wIn)
		const hLabel = el("label", "Height ")
		hLabel.append(hIn)

		sizeBar.append(wLabel, hLabel)
		for (const [label, preset] of [
			["+ Add element", "single"],
			["+ 8 Knobs", "knobs-8"],
			["+ 8 Faders", "faders-8"],
			["+ 4×4 Pads", "pads-4x4"],
			["+ 25 Keys", "keys-25"],
			["+ Place all controls", "from-controls"]
		]) {
			const btn = el("button", label, "secondary")
			btn.type = "button"
			btn.addEventListener("click", () => addSurfacePreset(preset))
			sizeBar.append(btn)
		}
		panel.append(sizeBar)

		// Interactive SVG Canvas
		const canvasWrap = el("div", undefined, "editor-canvas-wrap")
		const width = state.surface.width || 800
		const height = state.surface.height || 400
		const svg = svgEl("svg", {
			viewBox: `0 0 ${width} ${height}`,
			class: "editor-canvas",
			role: "application",
			"aria-label": "Interactive hardware panel layout editor"
		})
		svg.append(svgEl("rect", { x: 2, y: 2, width: width - 4, height: height - 4, rx: 12, fill: "#ffffff", stroke: "#000000", "stroke-width": 3 }))

		for (const [index, item] of state.surface.elements.entries()) {
			const selected = index === selectedElementIndex
			const x = (item.x / 100) * width
			const y = (item.y / 100) * height
			const w = (item.width / 100) * width
			const h = (item.height / 100) * height
			const cx = x + w / 2
			const cy = y + h / 2
			const r = Math.max(4, Math.min(w, h) / 2 - 2)

			const group = svgEl("g", {
				class: selected ? "canvas-el is-selected" : "canvas-el",
				tabindex: "0",
				"data-index": index
			})
			const fill = item.dark ? "#111111" : "#ffffff"
			const stroke = selected ? "#2b7a3d" : "#000000"
			const strokeW = selected ? 3 : 2

			if (item.kind === "knob" || item.kind === "round-button" || item.kind === "jack") {
				group.append(svgEl("circle", { cx, cy, r, fill, stroke, "stroke-width": strokeW }))
				if (item.kind === "knob") group.append(svgEl("line", { x1: cx, y1: cy, x2: cx, y2: cy - r + 3, stroke: item.dark ? "#ffffff" : stroke, "stroke-width": 2 }))
			} else if (item.kind === "fader") {
				group.append(
					svgEl("rect", { x, y, width: w, height: h, rx: 3, fill: "#ffffff", stroke, "stroke-width": strokeW }),
					svgEl("line", { x1: cx, y1: y + 6, x2: cx, y2: y + h - 6, stroke: "#000000", "stroke-width": 2 }),
					svgEl("rect", { x: x + 3, y: cy - 6, width: Math.max(4, w - 6), height: 12, rx: 2, fill: "#000000" })
				)
			} else {
				group.append(svgEl("rect", { x, y, width: w, height: h, rx: item.kind === "key" ? 1 : 4, fill: item.kind === "screen" ? "#111111" : fill, stroke, "stroke-width": strokeW }))
			}

			const labelText = svgEl("text", {
				x: cx,
				y: cy + 4,
				"text-anchor": "middle",
				"font-size": Math.max(10, Math.min(14, h * 0.35)),
				fill: (item.dark || item.kind === "screen") ? "#ffffff" : "#000000",
				"pointer-events": "none"
			})
			labelText.textContent = (item.label || item.id).slice(0, 14)
			group.append(labelText)

			// Resize handle for selected element
			if (selected) {
				const handle = svgEl("rect", {
					x: x + w - 8,
					y: y + h - 8,
					width: 10,
					height: 10,
					fill: "#2b7a3d",
					stroke: "#ffffff",
					"stroke-width": 1.5,
					class: "canvas-resize-handle"
				})
				handle.addEventListener("pointerdown", (event) => startCanvasDrag(event, svg, index, "resize"))
				group.append(handle)
			}

			group.addEventListener("pointerdown", (event) => {
				if (event.target.classList.contains("canvas-resize-handle")) return
				startCanvasDrag(event, svg, index, "move")
			})
			group.addEventListener("keydown", (event) => {
				const step = event.shiftKey ? 0.5 : 1.5
				if (event.key === "ArrowLeft") { item.x = Math.max(0, item.x - step); event.preventDefault() }
				else if (event.key === "ArrowRight") { item.x = Math.min(100 - item.width, item.x + step); event.preventDefault() }
				else if (event.key === "ArrowUp") { item.y = Math.max(0, item.y - step); event.preventDefault() }
				else if (event.key === "ArrowDown") { item.y = Math.min(100 - item.height, item.y + step); event.preventDefault() }
				else if (event.key === "Delete" || event.key === "Backspace") {
					state.surface.elements.splice(index, 1)
					selectedElementIndex = Math.min(index, state.surface.elements.length - 1)
					event.preventDefault()
				} else return
				saveDraft()
				render()
			})
			svg.append(group)
		}

		canvasWrap.append(svg)
		panel.append(canvasWrap, el("p", "Click an element to select it, drag to move, drag the green corner to resize, or use arrow keys to nudge.", "editor-muted"))

		// Selected element inspector
		const selected = state.surface.elements[selectedElementIndex]
		if (selected) {
			const inspector = el("div", undefined, "editor-inspector")
			const inspGrid = el("div", undefined, "editor-control-grid")

			const labelIn = el("input")
			labelIn.value = selected.label
			labelIn.addEventListener("input", () => { selected.label = labelIn.value; saveDraft(); render() })

			const idIn = el("input")
			idIn.value = selected.id
			idIn.addEventListener("input", () => { selected.id = idIn.value; saveDraft() })

			const kindSel = el("select")
			for (const kind of SURFACE_ELEMENT_KINDS) {
				const opt = el("option", kind)
				opt.value = kind
				kindSel.append(opt)
			}
			kindSel.value = selected.kind
			kindSel.addEventListener("change", () => { selected.kind = kindSel.value; saveDraft(); render() })

			const ctrlSel = el("select")
			const noneOpt = el("option", "None (unbound)")
			noneOpt.value = ""
			ctrlSel.append(noneOpt)
			for (const ctrl of state.controls) {
				const opt = el("option", `${ctrl.label || ctrl.id} (${ctrl.id})`)
				opt.value = ctrl.id
				ctrlSel.append(opt)
			}
			ctrlSel.value = selected.control || ""
			ctrlSel.addEventListener("change", () => { selected.control = ctrlSel.value; saveDraft() })

			inspGrid.append(
				field("Element label", labelIn),
				field("Element ID", idIn),
				field("Kind", kindSel),
				field("Linked MIDI control", ctrlSel)
			)

			const geomGrid = el("div", undefined, "editor-control-grid")
			for (const [prop, label] of [["x", "X (%)"], ["y", "Y (%)"], ["width", "Width (%)"], ["height", "Height (%)"]]) {
				const numIn = el("input")
				numIn.type = "number"
				numIn.step = "0.5"
				numIn.min = "0"
				numIn.max = "100"
				numIn.value = selected[prop]
				numIn.addEventListener("change", () => {
					selected[prop] = Math.max(0, Math.min(100, Number(numIn.value) || 0))
					if (selected.x + selected.width > 100) selected.x = Math.max(0, 100 - selected.width)
					if (selected.y + selected.height > 100) selected.y = Math.max(0, 100 - selected.height)
					saveDraft()
					render()
				})
				geomGrid.append(field(label, numIn))
			}

			const inspActions = el("div", undefined, "editor-control-actions")
			const darkLabel = el("label", undefined, "editor-checkbox")
			const darkIn = el("input")
			darkIn.type = "checkbox"
			darkIn.checked = Boolean(selected.dark)
			darkIn.addEventListener("change", () => { selected.dark = darkIn.checked; saveDraft(); render() })
			darkLabel.append(darkIn, el("span", "Dark fill (e.g. sharp key)"))

			const delBtn = el("button", "Delete element", "secondary")
			delBtn.type = "button"
			delBtn.addEventListener("click", () => {
				state.surface.elements.splice(selectedElementIndex, 1)
				selectedElementIndex = Math.min(selectedElementIndex, state.surface.elements.length - 1)
				saveDraft()
				render()
			})

			inspActions.append(darkLabel, delBtn)
			inspector.append(el("h3", `Selected element: ${selected.label || selected.id}`), inspGrid, geomGrid, inspActions)
			panel.append(inspector)
		}

		return panel
	}

	function startCanvasDrag(event, svg, index, mode) {
		event.preventDefault()
		selectedElementIndex = index
		const item = state.surface.elements[index]
		const rect = svg.getBoundingClientRect()
		if (!rect.width || !rect.height) {
			render()
			return
		}
		const startX = event.clientX
		const startY = event.clientY
		const origX = item.x
		const origY = item.y
		const origW = item.width
		const origH = item.height

		const onMove = (moveEvent) => {
			const dx = ((moveEvent.clientX - startX) / rect.width) * 100
			const dy = ((moveEvent.clientY - startY) / rect.height) * 100
			if (mode === "move") {
				item.x = Math.round(Math.max(0, Math.min(100 - item.width, origX + dx)) * 100) / 100
				item.y = Math.round(Math.max(0, Math.min(100 - item.height, origY + dy)) * 100) / 100
			} else {
				item.width = Math.round(Math.max(2, Math.min(100 - item.x, origW + dx)) * 100) / 100
				item.height = Math.round(Math.max(2, Math.min(100 - item.y, origH + dy)) * 100) / 100
			}
			render()
		}
		const onUp = () => {
			window.removeEventListener("pointermove", onMove)
			window.removeEventListener("pointerup", onUp)
			saveDraft()
			render()
		}
		window.addEventListener("pointermove", onMove)
		window.addEventListener("pointerup", onUp)
		render()
	}

	function renderSubmitTab(validation) {
		const panel = el("div", undefined, "editor-panel")
		const json = formatProfileJson(validation.profile)
		const pr = githubPullRequestSubmission(state)
		const issue = githubIssueSubmission(state)
		const email = emailSubmission(state)

		// Validation summary
		const valBox = el("div", undefined, validation.valid ? "editor-validation is-valid" : "editor-validation is-invalid")
		valBox.append(el("h3", validation.valid ? "Profile is valid and ready to submit" : `Fix ${validation.errors.length} ${validation.errors.length === 1 ? "issue" : "issues"} before submitting`))
		if (validation.errors.length) {
			const errList = el("ul")
			for (const err of validation.errors) {
				const li = el("li")
				const jump = el("button", err.message, "editor-link-btn")
				jump.type = "button"
				jump.addEventListener("click", () => { activeTab = err.tab; render() })
				li.append(jump)
				errList.append(li)
			}
			valBox.append(errList)
		}
		if (validation.warnings.length) {
			const warnList = el("ul", undefined, "editor-warnings")
			for (const warn of validation.warnings) warnList.append(el("li", warn.message))
			valBox.append(warnList)
		}
		panel.append(valBox)

		// Submission options: GitHub PR vs Email
		const submitGrid = el("div", undefined, "editor-submit-grid")

		// Card 1: GitHub Pull Request
		const prCard = el("section", undefined, "editor-submit-card")
		prCard.append(
			el("h3", "Submit via GitHub Pull Request"),
			el("p", `Best if you have a GitHub account. Opens GitHub’s web editor to add ${pr.filePath} and propose a Pull Request automatically — no local git setup needed.`)
		)
		const prActions = el("div", undefined, "editor-submit-actions")
		const prBtn = el("button", "Create Pull Request on GitHub")
		prBtn.type = "button"
		prBtn.dataset.action = "submit-github-pr"
		prBtn.disabled = !validation.valid
		const prStatus = el("p", "", "copy-status")
		prStatus.setAttribute("role", "status")
		prStatus.hidden = true

		prBtn.addEventListener("click", async () => {
			const latest = githubPullRequestSubmission(state)
			if (!latest.prefilled) {
				const copied = await copyText(latest.json, prStatus)
				prStatus.textContent = copied
					? `Profile JSON copied to clipboard (too large for a URL). Paste it into the GitHub editor for ${latest.filePath}, then click "Commit changes…" → "Propose changes".`
					: `Profile JSON is too large for a URL. Copy it from the preview below, paste into GitHub for ${latest.filePath}, and propose a pull request.`
			} else {
				prStatus.hidden = false
				prStatus.textContent = `Opened GitHub with ${latest.filePath} pre-filled. Review the file and click "Commit changes…" to open your Pull Request.`
			}
			window.open(latest.url, "_blank", "noopener,noreferrer")
		})

		const issueBtn = el("button", "Open GitHub Issue instead", "secondary")
		issueBtn.type = "button"
		issueBtn.dataset.action = "submit-github-issue"
		issueBtn.disabled = !validation.valid
		issueBtn.addEventListener("click", async () => {
			const latest = githubIssueSubmission(state)
			if (!latest.prefilled) {
				await copyText(latest.json, prStatus)
				prStatus.textContent = "Profile JSON copied to clipboard. Paste it into the GitHub issue form."
			}
			window.open(latest.url, "_blank", "noopener,noreferrer")
		})

		prActions.append(prBtn, issueBtn)
		prCard.append(prActions, prStatus)

		// Card 2: Email (no GitHub required)
		const emailCard = el("section", undefined, "editor-submit-card")
		emailCard.append(
			el("h3", "Submit via Email (no GitHub needed)"),
			el("p", `Don’t have a GitHub account? Send the profile directly to ${DEVICE_PROFILE_EMAIL}. We’ll review it and add it to the database for you.`)
		)
		const emailActions = el("div", undefined, "editor-submit-actions")
		const emailBtn = el("a", "Open email draft", "email-device")
		emailBtn.dataset.action = "submit-email"
		emailBtn.href = email.mailto
		const emailStatus = el("p", "", "copy-status")
		emailStatus.setAttribute("role", "status")
		emailStatus.hidden = true

		emailBtn.addEventListener("click", (event) => {
			if (!validation.valid) {
				event.preventDefault()
				emailStatus.hidden = false
				emailStatus.textContent = "Please fix the validation issues above before sending."
				return
			}
			const latest = emailSubmission(state)
			emailBtn.href = latest.mailto
			emailStatus.hidden = false
			if (!latest.jsonIncluded) {
				downloadFile(latest.filename, formatProfileJson(buildProfile(state)), "application/json")
				emailStatus.textContent = `Opened your email app and downloaded ${latest.filename}. Attach that file before sending.`
			} else {
				emailStatus.textContent = `Opened an email draft to ${DEVICE_PROFILE_EMAIL} with your full profile JSON included.`
			}
		})

		const copyEmailBtn = el("button", "Copy email draft", "secondary")
		copyEmailBtn.type = "button"
		copyEmailBtn.addEventListener("click", async () => {
			const latest = emailSubmission(state)
			const text = `To: ${latest.to}\nSubject: ${latest.subject}\n\n${latest.fullBody}`
			const copied = await copyText(text, emailStatus)
			emailStatus.textContent = copied
				? `Copied full email draft addressed to ${latest.to}. Paste it into your email client.`
				: "Clipboard access is unavailable. Copy the draft from the expandable preview below."
		})

		emailActions.append(emailBtn, copyEmailBtn)

		const emailPreview = el("details")
		emailPreview.append(
			el("summary", "View full email draft"),
			el("pre", `To: ${email.to}\nSubject: ${email.subject}\n\n${email.fullBody}`, "agent-prompt")
		)
		emailCard.append(emailActions, emailStatus, emailPreview)

		submitGrid.append(prCard, emailCard)
		panel.append(submitGrid)

		// Download & JSON Preview
		const downloadSection = el("div", undefined, "editor-subsection")
		downloadSection.append(el("h3", "Download & inspect profile files"))
		const dlActions = el("div", undefined, "control-toolbar")
		const dlJsonBtn = el("button", `Download ${validation.paths.id}.json`, "secondary")
		dlJsonBtn.type = "button"
		dlJsonBtn.addEventListener("click", () => downloadFile(`${validation.paths.id}.json`, json, "application/json"))

		const dlSvgBtn = el("button", "Download panel.svg", "secondary")
		dlSvgBtn.type = "button"
		dlSvgBtn.disabled = !validation.profile.surface?.elements?.length
		dlSvgBtn.addEventListener("click", () => downloadFile("panel.svg", generatePanelSvg(validation.profile), "image/svg+xml"))

		const copyJsonBtn = el("button", "Copy profile JSON", "secondary")
		copyJsonBtn.type = "button"
		const jsonCopyStatus = el("p", "", "copy-status")
		jsonCopyStatus.setAttribute("role", "status")
		jsonCopyStatus.hidden = true
		const jsonPreview = el("textarea", undefined, "editor-json-preview")
		jsonPreview.readOnly = true
		jsonPreview.value = json
		jsonPreview.setAttribute("aria-label", "Generated device profile JSON")

		copyJsonBtn.addEventListener("click", async () => {
			const copied = await copyText(json, jsonCopyStatus, jsonPreview)
			jsonCopyStatus.textContent = copied ? "Copied profile JSON to clipboard." : "Clipboard unavailable. The JSON is selected below."
		})

		dlActions.append(dlJsonBtn, dlSvgBtn, copyJsonBtn)
		downloadSection.append(dlActions, jsonCopyStatus, jsonPreview)
		panel.append(downloadSection)

		return panel
	}

	function render() {
		const validation = validateDraft(state)
		const feedback = el("p", statusBannerText, "editor-feedback")
		feedback.setAttribute("role", "status")
		feedback.hidden = !statusBannerText
		if (statusBannerKind) feedback.dataset.kind = statusBannerKind

		let tabBody
		if (activeTab === "basics") tabBody = renderBasicsTab(validation)
		else if (activeTab === "hardware") tabBody = renderHardwareTab()
		else if (activeTab === "controls") tabBody = renderControlsTab()
		else if (activeTab === "panel") tabBody = renderPanelTab()
		else tabBody = renderSubmitTab(validation)

		root.replaceChildren(renderHeader(), feedback, renderTabs(validation), tabBody)
	}

	function openForPorts(ports = [], observedEvents = []) {
		state = defaultDraft(ports, observedEvents)
		manualId = false
		manualModelSlug = false
		manualManufacturerSlug = false
		activeTab = "basics"
		selectedElementIndex = -1
		liveCaptureMode = false
		learningControlIndex = -1
		const inputIds = ports.filter((entry) => entry.direction === "Input").map((entry) => entry.port.id)
		boundPortIds = inputIds.length ? new Set(inputIds) : null
		boundPortSummary = ports.map((entry) => `${entry.direction}: ${entry.port.name || entry.port.id}`).join(" · ")
		saveDraft()
		const importedCount = state.controls.length
		setBanner(importedCount
			? `Pre-filled from your connected device (${importedCount} observed MIDI ${importedCount === 1 ? "control" : "controls"} imported).`
			: "Pre-filled from your connected device. Fill in the details below and submit via GitHub PR or email.")
		render()
	}

	function openBlank() {
		boundPortIds = null
		boundPortSummary = ""
		render()
	}

	function receiveMidi(port, data) {
		if (!liveCaptureMode && learningControlIndex < 0) return false
		if (boundPortIds && !boundPortIds.has(port.id)) return false
		const decoded = decodeMessage(data)
		if (!decoded || (decoded.type === "cc" && decoded.number >= 120)) return false

		if (learningControlIndex >= 0 && state.controls[learningControlIndex]) {
			const ctrl = state.controls[learningControlIndex]
			ctrl.messageType = decoded.type
			ctrl.channel = decoded.channel
			if (decoded.type === "cc" || decoded.type === "note") ctrl.number = decoded.number
			if (decoded.type === "programChange") ctrl.value = decoded.value
			if (decoded.type === "pitchBend") ctrl.max = 16383
			else if (ctrl.max === 16383) ctrl.max = 127
			if (decoded.type === "note") {
				ctrl.widget = "button"
				ctrl.momentary = true
			}
			const label = ctrl.label || ctrl.id
			learningControlIndex = -1
			saveDraft()
			setBanner(`Captured ${decoded.type.toUpperCase()}${decoded.number !== undefined ? ` ${decoded.number}` : ""} (Ch ${decoded.channel}) for "${label}".`)
			render()
			return true
		}

		if (liveCaptureMode) {
			if (decoded.type === "note" && decoded.value === 0) return true
			const existing = state.controls.find((c) =>
				c.messageType === decoded.type &&
				Number(c.channel || decoded.channel) === decoded.channel &&
				(decoded.number === undefined || Number(c.number) === decoded.number)
			)
			if (existing) return true
			const [captured] = controlsFromObservedEvents([{ bytes: Array.from(data) }])
			if (!captured) return false
			const used = new Set(state.controls.map((c) => c.id))
			captured.id = uniqueId(captured.id, used)
			state.controls.push(captured)
			saveDraft()
			setBanner(`Captured "${captured.label}" (Ch ${captured.channel}). Keep moving controls or click "Stop live MIDI capture".`)
			render()
			return true
		}
		return false
	}

	render()
	return {
		openForPorts,
		openBlank,
		receiveMidi,
		getState: () => state,
		render
	}
}
