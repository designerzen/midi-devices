// Identify an unknown device from the messages it sends. Every profile is reduced to a set of
// message features (CC numbers, pitch bend and so on). Each observed feature votes for the profiles
// that list it, weighted by how rare it is: CC 7 appears on nearly every device and says little,
// CC 102 appears on a few and says a lot. A feature the profile does not list counts against it.
// Profiles do not record direction, so a feature a device only receives is still a feature of it.
export const featureLabel = feature => {
	const [type, number] = feature.split(":")
	return type === "cc" ? `CC ${number}` : { note: "Notes", pitchBend: "Pitch bend", programChange: "Program change", channelPressure: "Channel pressure" }[type] ?? feature
}

// The feature for a channel voice message; channel mode messages (CC 120+) and system messages carry none.
export function messageFeature(data) {
	const [status, a] = data
	if (!(status >= 0x80 && status < 0xf0)) return
	switch (status & 0xf0) {
		case 0x80: case 0x90: return "note"
		case 0xb0: return a < 120 ? `cc:${a}` : undefined
		case 0xc0: return "programChange"
		case 0xd0: return "channelPressure"
		case 0xe0: return "pitchBend"
	}
}

const MESSAGE_FEATURES = { note: "note", pitchBend: "pitchBend", programChange: "programChange", channelPressure: "channelPressure" }

export function profileFeatures(profile) {
	const features = new Set()
	const add = message => {
		if (message?.type === "cc") features.add(`cc:${message.number}`)
		else if (MESSAGE_FEATURES[message?.type]) features.add(MESSAGE_FEATURES[message.type])
	}
	for (const control of profile.controls ?? []) {
		if (Number.isInteger(control.cc)) features.add(`cc:${control.cc}`)
		for (const message of [control.message, ...(control.messages ?? [])]) add(message)
	}
	for (const mode of profile.modes ?? []) for (const cc of mode.cc ?? []) features.add(`cc:${cc}`)
	// Declared emissions cover what the device sends even when no control drives it.
	for (const send of profile.sends ?? []) add(send)
	return features
}

export function createMidiIdentifier(profiles, { prior = () => 0, mismatchPenalty = 0.5, limit = 8, commonShare = 0.25 } = {}) {
	const entries = profiles.map(profile => ({ profile, features: profileFeatures(profile), prior: prior(profile) })).filter(entry => entry.features.size)
	const frequency = new Map()
	for (const { features } of entries) for (const feature of features) frequency.set(feature, (frequency.get(feature) ?? 0) + 1)
	const weight = feature => Math.log((entries.length + 1) / ((frequency.get(feature) ?? 0) + 1)) + 0.1
	// A profile whose features are all explained edges out a larger one that merely contains them (the matched / size term).
	// Profiles often omit universal messages (notes, sustain), so only a missing distinctive feature counts against a profile.
	const distinctive = feature => (frequency.get(feature) ?? 0) <= entries.length * commonShare
	const seen = new Map()

	const scored = () => {
		const observed = [...seen.keys()]
		const raw = entries.map(entry => {
			const matched = observed.filter(feature => entry.features.has(feature))
			const unexplained = observed.filter(feature => !entry.features.has(feature))
			const score = matched.reduce((sum, feature) => sum + weight(feature), 0)
				- mismatchPenalty * unexplained.filter(distinctive).reduce((sum, feature) => sum + weight(feature), 0) + entry.prior + matched.length / entry.features.size
			return { entry, score, matched, unexplained }
		})
		const top = Math.max(...raw.map(item => item.score), 0)
		const total = raw.reduce((sum, item) => sum + Math.exp(item.score - top), 0)
		return raw.map(item => ({ ...item, confidence: Math.exp(item.score - top) / total })).sort((a, b) => b.score - a.score)
	}

	return {
		// Accepts raw MIDI bytes; returns the observed feature when the message was useful evidence.
		observe(data, time = Date.now()) {
			const feature = messageFeature(data)
			if (!feature) return
			const value = feature === "pitchBend" ? data[1] | data[2] << 7 : data[feature === "note" ? 1 : 2]
			const item = seen.get(feature) ?? { count: 0, min: Infinity, max: -Infinity, first: time, last: time }
			item.count++
			item.min = Math.min(item.min, value)
			item.max = Math.max(item.max, value)
			item.last = time
			seen.set(feature, item)
			return feature
		},
		reset() { seen.clear() },
		observations() { return Object.fromEntries(seen) },
		// Ranked profiles. Profiles with exactly the same features are folded into one result, since MIDI alone cannot tell them apart.
		candidates() {
			if (!seen.size) return []
			const groups = new Map()
			for (const item of scored()) {
				if (item.score <= 0) continue
				const key = [...item.entry.features].sort().join()
				const group = groups.get(key)
				if (group) { group.equivalent.push(item.entry.profile.id); group.confidence += item.confidence }
				else groups.set(key, { id: item.entry.profile.id, name: item.entry.profile.name, score: item.score, confidence: item.confidence, matched: item.matched, unexplained: item.unexplained, equivalent: [] })
			}
			return [...groups.values()].slice(0, limit)
		},
		// identified: one clear winner; narrowing: some evidence, no winner yet; unknown: nothing fits.
		status() {
			const [best] = this.candidates()
			if (!seen.size) return { state: "waiting", remaining: entries.length }
			if (!best) return { state: "unknown", remaining: 0 }
			const remaining = scored().filter(item => item.confidence > 0.01).length
			return { state: best.confidence >= 0.8 ? "identified" : "narrowing", best, remaining }
		},
		// The unobserved feature that splits the remaining likely candidates most evenly: ask the user to try it.
		nextEvents(count = 3) {
			const likely = scored().filter(item => item.confidence > 0.01).slice(0, 50)
			const total = likely.reduce((sum, item) => sum + item.confidence, 0)
			const share = new Map()
			for (const { entry, confidence } of likely) {
				for (const feature of entry.features) if (!seen.has(feature)) share.set(feature, (share.get(feature) ?? 0) + confidence / total)
			}
			return [...share].map(([feature, p]) => ({ feature, label: featureLabel(feature), splits: p * (1 - p) })).filter(item => item.splits > 0)
				.sort((a, b) => b.splits - a.splits || a.feature.localeCompare(b.feature)).slice(0, count)
		}
	}
}
