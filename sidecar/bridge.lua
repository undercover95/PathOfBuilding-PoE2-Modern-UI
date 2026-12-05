-- PoB headless JSON bridge.
-- Protocol: one JSON request per line on stdin  -> {"id":1,"cmd":"summary","args":{...}}
--           one JSON response per line on stdout -> {"id":1,"ok":true,"result":...} or {"id":1,"ok":false,"error":"..."}
-- Must be started with the working directory set to PathOfBuilding-PoE2/src.

package.path = "../runtime/lua/?.lua;../runtime/lua/?/init.lua;" .. package.path
package.cpath = "../runtime/?.dll;" .. package.cpath

-- stdout is reserved for the protocol; PoB's own logging goes to stderr
local out = io.stdout
function print(...)
	local parts = { }
	for i = 1, select("#", ...) do parts[i] = tostring((select(i, ...))) end
	io.stderr:write(table.concat(parts, "\t"), "\n")
end
io.output(io.stderr)

dofile("HeadlessWrapper.lua")
local json = require("dkjson")

local function send(msg)
	out:write(json.encode(msg), "\n")
	out:flush()
end

if not build then
	send({ id = 0, ok = false, error = "PoB failed to start: " .. tostring(__mainObject__.promptMsg) })
	os.exit(1)
end

local function recalc()
	-- Full DPS is always on in this app: every skill counts towards it (Calcs.calcFullDPS sums the
	-- groups PoB marks includeInFullDPS), so there is no per-skill toggle.
	for _, group in ipairs(build.skillsTab.socketGroupList) do
		group.includeInFullDPS = true
	end
	-- PoB counts gem groups only while its Skills tab is drawn, which never happens here: without this
	-- the "too many gem groups" warning is missing or left over from another build.
	build.skillsTab:UpdateGlobalGemCountAssignments()
	build.buildFlag = true
	runCallback("OnFrame")
end

local function isSupport(gemData)
	return gemData and gemData.grantedEffect and gemData.grantedEffect.support and true or false
end

-- The attribute a gem is coloured by in game: its largest requirement (nil for colourless gems).
local function gemAttr(gemData)
	if not gemData then return nil end
	local s, d, i = gemData.reqStr or 0, gemData.reqDex or 0, gemData.reqInt or 0
	if s == 0 and d == 0 and i == 0 then return nil end
	if s >= d and s >= i then return "str" elseif d >= i then return "dex" else return "int" end
end

-- A sidebar dropdown as data, or nil when PoB hides it for the current main skill.
local function dropdownState(ctrl)
	if not ctrl or not ctrl:IsShown() then return nil end
	local options = { }
	for i, v in ipairs(ctrl.list) do
		options[i] = type(v) == "table" and tostring(v.label or v.val or "") or tostring(v)
	end
	return { options = options, selected = ctrl.selIndex, enabled = ctrl:IsEnabled() and true or false }
end

-- The app shows a hand-picked subset of PoB's sidebar stats. Each is formatted by PoB itself:
-- Build:AddDisplayStatList runs on one display-stat definition at a time, so PoB's conditions
-- (hidden when zero, attack vs spell variants) and colours (e.g. uncapped resistances) still apply.
local CHARACTER_STATS = {
	"FullDPS",
	"Life", "EnergyShield", "Mana", "Spirit", "SpiritUnreserved", "Ward",
	"FireResist", "ColdResist", "LightningResist", "ChaosResist",
	"Evasion", "Armour", "TotalEHP", "EffectiveMovementSpeedMod",
	"LifeRegenRecovery", "ManaRegenRecovery", "EnergyShieldRegenRecovery", "NetLifeRegen",
	"Str", "Dex", "Int",
}
local MAIN_SKILL_STATS = {
	"CombinedDPS", "TotalDPS", "TotalDot", "AverageHit", "Speed",
	"PreEffectiveCritChance", "CritMultiplier", "HitChance",
	"Cooldown", "AreaOfEffectRadiusMetres",
	"WarcryCastTime", "ChannelTime", "TrapThrowingTime", "TrapCooldown", "MineLayingTime", "TotemPlacementTime",
	"FiringRate", "ReloadTime", "SealCooldown", "SealMax", "TimeMaxSeals", "ActiveMinionLimit",
	"ManaCost", "ManaPerSecondCost", "LifeCost", "ESCost",
}
-- Skill stats PoB's Calcs tab shows but its sidebar list leaves out (BuildDisplayStats.lua comments them
-- out); labels and formats copied from CalcSections.lua so PoB still does the formatting.
local SKILL_INFO_STATS = {
	{ stat = "Duration", label = "Skill Duration", fmt = ".2fs", flag = "duration" },
	{ stat = "ProjectileCount", label = "Projectile Count", fmt = "d", flag = "projectile" },
	-- these output raw text ("Cannot chain", "All targets") when the count doesn't apply, so read them as-is
	{ stat = "ChainMaxString", label = "Max Chain Count", raw = true },
	{ stat = "PierceCountString", label = "Pierce Count", raw = true },
	{ stat = "ForkCountString", label = "Fork Count", raw = true },
	{ stat = "SplitCountString", label = "Split Count", raw = true },
}
-- What the passive tree alone contributes (Calcs.lua: output["Spec:*"], summed with source = "Tree").
local TREE_STATS = {
	"Spec:LifeInc", "Spec:ManaInc", "Spec:EnergyShieldInc", "Spec:EvasionInc", "Spec:ArmourInc",
}

-- Rows of the given display-stat definitions for one actor, as { key, label, value, over } (colour codes kept).
local function statRows(statList, actor, actorName)
	local box = build.controls.statBox
	local saved = box.list
	box.list = { }
	local rows = { }
	for _, statData in ipairs(statList) do
		local ok = pcall(build.AddDisplayStatList, build, { statData }, actor, actorName or "player")
		local row = ok and box.list[1]
		if row and row[1] then
			-- Build:FormatStat appends the over-cap part itself ("75%^x808080 (+10%)"); split it off so
			-- the UI can show it smaller, which a narrow stat tile needs.
			local value, over = row[2]:match("^(.-)%^x808080%s*(.*)$")
			rows[#rows + 1] = { key = statData.stat, label = row[1], value = value or row[2], over = over ~= "" and over or nil }
			box.list = { } -- AddDisplayStatList appends; keep only this definition's row
		end
	end
	box.list = saved
	return rows
end

-- Stats whose output is already text (or "Cannot ..."), which FormatStat can't handle.
local function rawStat(statData, actor)
	local value = actor.output[statData.stat]
	if value == nil then return nil end
	if type(value) == "number" and value == 0 then return nil end
	if type(value) == "string" and not (tonumber(value) and tonumber(value) > 0) then return nil end
	return { key = statData.stat, label = "^7" .. statData.label .. ":", value = "^7" .. tostring(value) }
end

-- When a minion skill is main, PoB's sidebar shows the minion's own stats; the app takes the handful
-- that answer "what does my minion do", from PoB's minionDisplayStats definitions.
local MINION_STATS = { "AverageDamage", "Speed", "TotalDPS", "TotalDot", "Life" }

-- First definition of `key` that PoB would show for this actor, as { key, label, value, over } (colour codes kept).
local function displayStatIn(statList, key, actor, actorName)
	for _, statData in ipairs(statList) do
		if statData.stat == key and not statData.childStat then
			local row = statRows({ statData }, actor, actorName)[1]
			if row then return row end
		end
	end
end

local function pickStats(keys, actor)
	local out = { }
	if not (actor) then return out end
	for _, key in ipairs(keys) do
		local row = displayStatIn(build.displayStats, key, actor, "player")
		if row then table.insert(out, row) end
	end
	return out
end

-- Ailments and mana sustain of the main skill, which PoB's sidebar list lacks. A row that would read 0 is left out.
local function pickSustain(out)
	local rows = { }
	local function add(key, label, value) table.insert(rows, { key = key, label = label, value = value }) end
	local function percent(v) return (v < 1 and "%.2f%%" or v < 10 and "%.1f%%" or "%.0f%%"):format(v) end
	-- PoB's ailment DPS is an average over time, which reads as next to nothing when the ailment rarely lands:
	-- show what it does while on the enemy, and the chance per hit.
	for _, kind in ipairs({ "Ignite", "Bleed", "Poison" }) do
		local dps, uptime = out[kind .. "DPS"], math.min(out[kind .. "StackPotential"] or 1, 1)
		if dps and dps > 0 and uptime > 0 then
			-- with several stacks "while on" would mean all of them at once, so only the average is shown
			if (out[kind .. "StacksMax"] or 1) > 1 then
				add(kind .. "DPS", kind .. " DPS", ("%.0f"):format(dps))
			else
				add(kind .. "DPS", kind .. " DPS while active", ("%.0f"):format(dps / uptime))
			end
		end
	end
	for _, kind in ipairs({ "Ignite", "Shock", "Bleed", "Poison" }) do
		local chance = out[kind .. "Chance"]
		if chance and (chance >= 0.5 or chance > 0 and (out[kind .. "DPS"] or 0) > 0) then add(kind .. "Chance", kind .. " chance", percent(chance)) end
	end
	-- using the skill without pause; leech and mana on hit count, flasks and recoup don't
	local cost = out.ManaPerSecondCost
	if cost and cost > 0 then
		local pool = out.ManaUnreserved or 0
		local drain = cost - (out.NetManaRegen or out.ManaRegenRecovery or 0) - (out.ManaLeechGainRate or 0)
		local verdict = (out.ManaCost or 0) > pool and "^1Not enough"
			or drain > 0 and ("^1Out in %.1f s"):format(pool / drain) or "Sustains"
		add("ManaSustain", colorCodes.MANA .. "Mana sustain", verdict)
	end
	return rows
end

local function pickSkillInfo(actor)
	local out = { }
	for _, statData in ipairs(SKILL_INFO_STATS) do
		local row = statData.raw and rawStat(statData, actor) or statRows({ statData }, actor)[1]
		if row then table.insert(out, row) end
	end
	for _, row in ipairs(pickSustain(actor.output)) do table.insert(out, row) end
	return out
end

local function pickMinionStats()
	local env = build.calcsTab.mainEnv
	if not (env and env.minion) then return nil end
	local out = { }
	for _, key in ipairs(MINION_STATS) do
		local row = displayStatIn(build.minionDisplayStats, key, env.minion, "minion")
		if row then table.insert(out, row) end
	end
	return out
end

-- Where each resistance comes from: the flat modifiers PoB itself adds up (CalcDefence), one row per
-- source ("Item:3:Name", "Tree:1234", ...), largest first.
local function resistSources(player)
	local out = { }
	for _, elem in ipairs({ "Fire", "Cold", "Lightning", "Chaos" }) do
		local names = { elem .. "Resist", elem ~= "Chaos" and "ElementalResist" or nil }
		local rows, byLabel = { }, { }
		for _, entry in ipairs(player.modDB:Tabulate("BASE", nil, unpack(names))) do
			local source = entry.mod.source or "Other"
			local kind, rest = source:match("^([^:]*):?(.*)$")
			local label = rest ~= "" and rest or kind
			if kind == "Item" then
				label = rest:match("^%d+:(.*)$") or rest
			elseif kind == "Tree" then
				local node = build.spec.nodes[tonumber(rest)]
				label = "Passive: " .. (node and node.dn or rest)
			elseif kind == "Skill" then
				local skill = build.data.skills[rest]
				label = "Skill: " .. (skill and skill.name or rest)
			elseif kind == "Base" then
				label = entry.value < 0 and "Base penalty" or "Base"
			end
			if entry.value ~= 0 then
				local row = byLabel[label]
				if not row then
					row = { source = label, value = 0 }
					byLabel[label] = row
					table.insert(rows, row)
				end
				row.value = row.value + entry.value
			end
		end
		table.sort(rows, function(a, b) return a.value > b.value end)
		out[elem .. "Resist"] = rows
	end
	return out
end

-- The biggest single hit of each damage type the character survives, in PoB's sidebar order.
local function maxHits(out)
	local hits = { }
	for _, kind in ipairs({ "Physical", "Fire", "Cold", "Lightning", "Chaos" }) do
		local value = out[kind.."MaximumHitTaken"]
		if value and value < math.huge then table.insert(hits, { kind = kind, value = value }) end -- immune: no limit
	end
	return hits
end

-- Recovery beyond regeneration (which is among the character stats), for the sidebar's Recovery list.
local function recoveryRows(out)
	local rows = { }
	local function add(label, value, fmt, help)
		if value and value >= 0.5 and value < math.huge then table.insert(rows, { label = label, value = fmt:format(value), help = help }) end
	end
	add("Life leech", out.LifeLeechGainRate, "%.0f", "Life per second from leech and gain on hit with your main skill.")
	add("ES leech", out.EnergyShieldLeechGainRate, "%.0f", "Energy shield per second from leech and gain on hit with your main skill.")
	if (out.EnergyShield or 0) > 0 and (out.EnergyShieldRecharge or 0) >= 0.5 then
		add("ES recharge", out.EnergyShieldRecharge, "%.0f", "Energy shield per second once recharge has started.")
		add("Recharge delay", out.EnergyShieldRechargeDelay, "%.1f s", "Time without taking damage before energy shield starts to recharge.")
	end
	return rows
end

-- Small Performance cards: a title and label/value rows, each row and card only when the build has it.
local function facts(out)
	local cards = { }
	-- a row that would read 0 is left out
	local function card(title, help, list)
		local rows = { }
		for _, row in ipairs(list) do
			local label, value, fmt = row[1], row[2], row[3]
			if value and value >= (fmt:find("%.0f", 1, true) and 0.5 or 0.005) and value < math.huge then table.insert(rows, { label = label, value = fmt:format(value) }) end
		end
		if rows[1] then table.insert(cards, { title = title, help = help, rows = rows }) end
	end
	card("Avoidance", "Chance that a hit misses you, is blocked or is deflected (partly prevented), against the enemy level in the configuration.", {
		{ "Evade", out.noSplitEvade and out.EvadeChance, "%.0f%%" },
		{ "Evade melee", out.splitEvade and out.MeleeEvadeChance, "%.0f%%" },
		{ "Evade projectile", out.splitEvade and out.ProjectileEvadeChance, "%.0f%%" },
		{ "Block", out.EffectiveBlockChance, "%.0f%%" },
		{ "Spell block", out.EffectiveSpellBlockChance, "%.0f%%" },
		{ "Deflect", out.DeflectChance, "%.0f%%" },
	})
	return cards
end

local function summary()

	-- Equipment: the gear slots PoB currently shows (not tree jewel sockets), and every item in the
	-- build with the slots it fits, so the UI can list versions of an item per slot.
	local itemsTab = build.itemsTab
	local slots = { }
	for _, slot in ipairs(itemsTab.orderedSlots) do
		if not slot.nodeId and slot:IsShown() then
			table.insert(slots, { name = slot.slotName, label = slot.label, itemId = slot.selItemId ~= 0 and slot.selItemId or nil })
		end
	end
	local items = { }
	for _, id in ipairs(itemsTab.itemOrderList) do
		local item = itemsTab.items[id]
		if item then
			local fits, equipped = { }, { }
			for _, slot in ipairs(slots) do
				if itemsTab:IsItemValidForSlot(item, slot.name) then table.insert(fits, slot.name) end
				if slot.itemId == id then table.insert(equipped, slot.name) end
			end
			local runes = { } -- what each rune socket holds, "None" when empty
			local effects, known = { }, { }
			if (item.itemSocketCount or 0) > 0 then
				for _, rune in ipairs(itemsTab:GetValidRunesForItem(item)) do known[rune.name] = table.concat(rune.lines, "\n") end
			end
			for i = 1, item.itemSocketCount or 0 do
				runes[i] = item.runes[i] or "None"
				effects[i] = runes[i] ~= "None" and known[runes[i]] or ""
			end
			table.insert(items, { id = id, name = item.name, base = item.baseName, rarity = item.rarity, fits = fits, equipped = equipped, sockets = item.itemSocketCount, runes = runes[1] and runes or nil, runeEffects = effects[1] and effects or nil })
		end
	end

	-- Why PoB greys out a weapon set checkbox (the same tests as its set1Enabled/set2Enabled controls); nil if it doesn't
	local function setLock(group, set)
		local tab = build.skillsTab
		if group.forcedBoth then
			return "This skill reserves Spirit, so it is always on in both weapon sets"
		elseif tab:IsSocketGroupWeaponSetLocked(group) then
			return "This skill follows the weapon set of the item that grants it"
		elseif not tab:IsSocketGroupWeaponSetValid(group, set) then
			return "This skill can't be used with the weapons in this set"
		end
	end

	local skills = { }
	for i, group in ipairs(build.skillsTab.socketGroupList) do
		local gems = { }
		for gi, gem in ipairs(group.gemList) do
			table.insert(gems, {
				index = gi,
				name = gem.gemData and gem.gemData.name or gem.nameSpec,
				gemId = gem.gemId,
				level = gem.level,
				quality = gem.quality,
				maxLevel = gem.gemData and gem.gemData.naturalMaxLevel,
				enabled = gem.enabled ~= false,
				support = isSupport(gem.gemData),
				attr = gemAttr(gem.gemData),
				error = gem.errMsg,
			})
		end
		local activeSkills = { }
		for _, activeSkill in ipairs(group.displaySkillList or { }) do
			table.insert(activeSkills, build.calcsTab.calcs.getActiveSkillDisplayName(activeSkill))
		end
		table.insert(skills, {
			index = i,
			label = group.displayLabel or "?",
			customLabel = group.label,
			enabled = group.enabled ~= false,
			main = build.mainSocketGroup == i,
			mainActiveSkill = group.mainActiveSkill or 1,
			activeSkills = activeSkills,
			source = group.source, -- set for skills granted by items; those can't be deleted
			set1 = group.set1 ~= false,
			set2 = group.set2 ~= false,
			set1Lock = setLock(group, 1),
			set2Lock = setLock(group, 2),
			gems = gems,
		})
	end

	-- The main-skill options PoB's sidebar shows for the current main skill (Build:RefreshSkillSelectControls
	-- decides which apply); a field is nil when the option doesn't apply to this skill.
	local c = build.controls
	local mainSkill = {
		group = build.mainSocketGroup,
		statSet = dropdownState(c.statSet),
		part = dropdownState(c.mainSkillPart),
		stages = c.mainSkillStageCount:IsShown() and (tonumber(c.mainSkillStageCount.buf) or 1) or nil,
		mines = c.mainSkillMineCount:IsShown() and (tonumber(c.mainSkillMineCount.buf) or 0) or nil,
		minion = dropdownState(c.mainSkillMinion),
		minionSkill = dropdownState(c.mainSkillMinionSkill),
	}
	local out = build.calcsTab.mainOutput or { }
	local player = build.calcsTab.mainEnv and build.calcsTab.mainEnv.player
	local mainSkillStats = pickStats(MAIN_SKILL_STATS, player)
	if player then
		for _, row in ipairs(pickSkillInfo(player)) do table.insert(mainSkillStats, row) end
	end

	local spec = build.spec
	local alloc, overrides = { }, { }
	for id in pairs(spec.allocNodes) do
		table.insert(alloc, id)
	end
	for id, node in pairs(spec.hashOverrides) do
		overrides[tostring(id)] = { name = node.dn, icon = node.icon }
	end
	local used, ascUsed = spec:CountAllocNodes()

	return {
		tree = {
			version = spec.treeVersion, -- UI refetches `tree` geometry when this changes
			classId = spec.curClassId,
			ascendClassId = spec.curAscendClassId,
			ascendancyName = spec.curAscendClassBaseName,
			alloc = alloc,
			overrides = overrides,
			used = used,
			ascUsed = ascUsed,
		},
		maxHits = maxHits(out),
		facts = facts(out),
		recovery = recoveryRows(out),
		-- nil is PoB's default, Pinnacle
		enemy = ({ None = "a normal monster", Boss = "a standard boss", Uber = "an Uber Pinnacle boss" })[build.configTab.input.enemyIsBoss] or "a Pinnacle boss",
		league = build.importTab.lastLeague, -- as of the last account import; nil otherwise
		className = build.spec.curClassName,
		ascendClassName = build.spec.curAscendClassName,
		level = build.characterLevel,
		character = pickStats(CHARACTER_STATS, player),
		resistSources = player and resistSources(player) or nil,
		mainSkillStats = mainSkillStats,
		minionStats = pickMinionStats(),
		treeStats = pickStats(TREE_STATS, player),
		warnings = build.controls.warnings.lines,
		equipment = { slots = slots, items = items },
		skills = skills,
		mainSkill = mainSkill,
		spirit = out.Spirit and { total = out.Spirit, unreserved = out.SpiritUnreserved } or nil,
	}
end

local handlers = { }

function handlers.ping() return "pong" end

function handlers.summary() return summary() end

-- Classes a new character can be (those of the newest tree).
function handlers.newBuild(args)
	newBuild()
	if args and args.className then
		local classId
		for id, class in pairs(build.spec.tree.classes) do
			if class.name == args.className then classId = id end
		end
		assert(classId, "unknown class")
		build.spec:SelectClass(classId)
		if args.ascendancy then
			local ascId
			for id, asc in pairs(build.spec.curClass.classes) do
				if asc.name == args.ascendancy then ascId = id end
			end
			assert(ascId, "unknown ascendancy for this class")
			build.spec:SelectAscendClass(ascId)
		end
		build.spec:AddUndoState()
	end
	recalc()
	return summary()
end

-- Remove skill group `index` as SkillListControl:OnSelDelete does (without its confirmation popup),
-- keeping the main-skill pointers on the same groups. The caller recalculates.
local function removeGroupAt(index)
	local group = build.skillsTab.socketGroupList[index]
	table.remove(build.skillsTab.socketGroupList, index)
	if build.skillsTab.displayGroup == group then
		build.skillsTab:SetDisplayGroup()
	end
	if build.mainSocketGroup > index then
		build.mainSocketGroup = build.mainSocketGroup - 1
	end
	if (build.calcsTab.input.skill_number or 1) > index then
		build.calcsTab.input.skill_number = build.calcsTab.input.skill_number - 1
	end
	build.buildFlag = true
end

-- Importing a character twice into one PoB build without "Delete skills" repeats every group, which
-- doubles Spirit reservations and Full DPS. Drop groups that exactly repeat an earlier one (same gems,
-- levels, quality, on/off state). Item-granted groups are left to PoB, which regenerates them.
local function removeDuplicateSkillGroups()
	local function key(group)
		local parts = { tostring(group.enabled ~= false), group.label or "" }
		for _, gem in ipairs(group.gemList) do
			table.insert(parts, table.concat({ gem.gemId or gem.nameSpec or "?", gem.level or "", gem.quality or "", tostring(gem.enabled ~= false) }, "/"))
		end
		return table.concat(parts, "|")
	end
	local seen, removed = { }, 0
	local i = 1
	while i <= #build.skillsTab.socketGroupList do
		local group = build.skillsTab.socketGroupList[i]
		local k = not group.source and #group.gemList > 0 and key(group)
		if k and seen[k] then
			removeGroupAt(i)
			removed = removed + 1
		else
			if k then seen[k] = true end
			i = i + 1
		end
	end
	return removed
end

function handlers.loadXml(args)
	assert(type(args.xml) == "string" and args.xml:find("<PathOfBuilding"), "args.xml must be PoB build XML")
	-- Files come from anywhere. PoB only pops up a message on one it can't read, which headless never shows,
	-- so check first: otherwise a blank build would pass as the imported one.
	local parsed = common.xml.ParseXML(args.xml)
	assert(parsed and parsed[1] and parsed[1].elem == "PathOfBuilding2", "this file is not a readable Path of Exile 2 build")
	loadBuildFromXML(args.xml, args.name)
	if not build.targetVersion then
		-- no or old version tag: PoB stops at a "convert this build?" popup, so answer it
		main:SetMode("BUILD", false, args.name or "", args.xml, true)
		runCallback("OnFrame")
		main:ClosePopup()
	end
	local removed = removeDuplicateSkillGroups()
	recalc() -- the loaded file may not mark any skill for Full DPS
	local s = summary()
	s.removedDuplicates = removed > 0 and removed or nil
	return s
end

function handlers.exportXml()
	return build:SaveDB("export")
end

function handlers.addItem(args)
	assert(type(args.text) == "string" and args.text ~= "", "args.text must be item text")
	build.itemsTab:CreateDisplayItemFromRaw(args.text, true)
	assert(build.itemsTab.displayItem, "PoB could not parse that item")
	build.itemsTab:AddDisplayItem() -- auto-equips into a free slot, as pasting into PoB does
	recalc()
	local s = summary()
	s.addedItemId = build.itemsTab.itemOrderList[#build.itemsTab.itemOrderList]
	return s
end

-- A PoB Tooltip's lines as data: { text (colour codes kept), title?, italic? } or { sep = true }.
local function tooltipLines(tooltip)
	local lines = { }
	for _, line in ipairs(tooltip.lines) do
		if line.text then
			-- PoB indents header lines (also after a leading colour code) to make room for its icon
			local text = line.text:gsub("^%s+", "")
			text = text:gsub("^(%^x%x%x%x%x%x%x)%s+", "%1"):gsub("^(%^%d)%s+", "%1")
			table.insert(lines, {
				text = text,
				title = (line.size or 0) >= 20 or nil,
				italic = line.font == "FONTIN ITALIC" or nil,
			})
		elseif #lines > 0 and not lines[#lines].sep then
			table.insert(lines, { sep = true })
		end
	end
	return lines
end

-- ---- Items: same calls as PoB's Items tab (item text editor Save/Create, slot dropdown, delete).

local function itemById(id)
	local item = build.itemsTab.items[tonumber(id)]
	assert(item, "no item " .. tostring(id))
	return item
end

-- Parse item text the way PoB does; fails clearly instead of producing a broken item.
local function parseItem(text)
	assert(type(text) == "string" and text:find("%S"), "the item text is empty")
	local ok, item = pcall(function() return new("Item"):Item(text) end)
	assert(ok and item and item.base, "PoB can't read this item (check the rarity, name and base type lines)")
	return item
end

-- Add item text as a new, unequipped item (as the editor's Create); returns the summary plus its id.
local function addItemFromText(text)
	parseItem(text)
	local itemsTab = build.itemsTab
	itemsTab:CreateDisplayItemFromRaw(text, true)
	itemsTab:AddDisplayItem(true)
	recalc()
	local s = summary()
	s.addedItemId = itemsTab.itemOrderList[#itemsTab.itemOrderList]
	return s
end

function handlers.itemText(args)
	return itemById(args.id):BuildRaw()
end

-- a mod line without colours, {tags} and numbers, so a rolled line matches its affix's "(10-19)" text
local function modKey(line)
	return (StripEscapes(line):gsub("%b{}", ""):gsub("%(%-?[%d%.]+%-%-?[%d%.]+%)", "#"):gsub("[%+%-]?%d+%.?%d*", "#"):gsub("[%+%-]#", "#"):lower())
end

-- Rewrites each number or "(lo-hi)" roll in an affix line, left to right, with f(n, lo, hi, original)
local function mapRolls(text, f)
	local out, at, n = { }, 1, 0
	while true do
		local s, e, lo, hi = text:find("%((%-?[%d%.]+)%-(%-?[%d%.]+)%)", at)
		local ns, ne, num = text:find("(%d+%.?%d*)", at)
		if ns and (not s or ns < s) then s, e, lo, hi = ns, ne, num, num end
		if not s then break end
		n = n + 1
		table.insert(out, text:sub(at, s - 1))
		table.insert(out, f(n, tonumber(lo), tonumber(hi), text:sub(s, e)))
		at = e + 1
	end
	table.insert(out, text:sub(at))
	return table.concat(out)
end

local affixOptions

-- The stats the "add stat" list offers: affixes that can roll on this base and that PoB understands, one per
-- stat. `label` spans every tier's rolls, `text` (what gets added) has the lowest. Single-line affixes
-- win over hybrid ones, whose smaller rolls would otherwise widen the range.
function affixOptions(item)
	local best = { }
	for _, mod in pairs(item.affixes or { }) do
		if (mod.type == "Prefix" or mod.type == "Suffix") and item:GetModSpawnWeight(mod) > 0 then
			local single = #mod == 1
			for _, line in ipairs(mod) do
				local key = modKey(line)
				local option = best[key]
				if not option or (single and not option.single) then
					option = { line = line, type = mod.type, single = single, key = key, rolls = { } }
					best[key] = option
				end
				if single == option.single then
					mapRolls(line, function(n, lo, hi)
						local roll = option.rolls[n] or { lo, lo }
						option.rolls[n] = { math.min(roll[1], lo, hi), math.max(roll[2], lo, hi) }
						return ""
					end)
				end
			end
		end
	end
	local options = { }
	for key, option in pairs(best) do
		local function fill(show)
			return mapRolls(option.line, function(n, _, _, original)
				local roll = option.rolls[n]
				if roll[1] == roll[2] then return original end
				return show(roll)
			end)
		end
		local text = fill(function(roll) return tostring(roll[1]) end)
		local modList, extra = modLib.parseMod(text)
		if modList and not extra then
			table.insert(options, { text = text, label = fill(function(roll) return "(" .. roll[1] .. "-" .. roll[2] .. ")" end), type = option.type, key = key })
		end
	end
	table.sort(options, function(a, b) return (a.key:gsub("[^%a ]", "")) < (b.key:gsub("[^%a ]", "")) end)
	return options
end

-- The rune sockets of the item in `text` (the editor's unsaved item) and what can go in them.
function handlers.socketOptions(args)
	local item = parseItem(args.text)
	local sockets, runes = { }, { }
	for i = 1, item.itemSocketCount or 0 do sockets[i] = item.runes[i] or "None" end
	for _, rune in ipairs(build.itemsTab:GetValidRunesForItem(item)) do
		table.insert(runes, { name = rune.name, label = rune.label, level = rune.req, limit = tonumber(rune.limit) })
	end
	return { sockets = sockets, runes = runes }
end

-- The same item text with another rune or soul core in one socket; PoB rewrites the stats it gives.
function handlers.setRune(args)
	local item = parseItem(args.text)
	local socket = tonumber(args.socket)
	assert(socket and socket >= 1 and socket <= (item.itemSocketCount or 0), "no such socket")
	local valid = false
	for _, rune in ipairs(build.itemsTab:GetValidRunesForItem(item)) do
		valid = valid or rune.name == args.rune
	end
	assert(valid, "that can't go in this item")
	item.runes[socket] = args.rune
	item:UpdateRunes()
	item:BuildAndParseRaw()
	return item:BuildRaw()
end

function handlers.affixOptions(args)
	return affixOptions(itemById(args.id))
end

-- Lists a magic or rare item's explicit mods under "Prefixes" and "Suffixes". Game text doesn't say which
-- is which, so each line is looked up in PoB's affix table, preferring affixes that can roll on this base.
local function groupAffixes(item, lines)
	if item.rarity ~= "RARE" and item.rarity ~= "MAGIC" then return lines end
	local types, rollable = { }, { }
	for _, mod in pairs(item.affixes or { }) do
		if mod.type == "Prefix" or mod.type == "Suffix" then
			local canRoll = item:GetModSpawnWeight(mod) > 0
			for _, text in ipairs(mod) do
				local key = modKey(text)
				if canRoll or not rollable[key] then
					types[key] = mod.type
					rollable[key] = canRoll or nil
				end
			end
		end
	end
	local explicit = { }
	for _, modLine in ipairs(item.explicitModLines) do explicit[modKey(modLine.line)] = true end
	local groups, order = { Prefix = { }, Suffix = { }, Other = { } }, { }
	local rest, at = { }, nil
	for _, line in ipairs(lines) do
		local key = line.text and modKey(line.text)
		if key and explicit[key] then
			at = at or #rest + 1
			table.insert(groups[types[key] or "Other"], line)
		else
			table.insert(rest, line)
		end
	end
	if not at or (#groups.Prefix == 0 and #groups.Suffix == 0) then return lines end
	for _, group in ipairs({ { "Prefix", "Prefixes" }, { "Suffix", "Suffixes" }, { "Other", "Other" } }) do
		if #groups[group[1]] > 0 then
			table.insert(order, { text = "^8" .. group[2] })
			for _, line in ipairs(groups[group[1]]) do table.insert(order, line) end
		end
	end
	for i = #order, 1, -1 do table.insert(rest, at, order[i]) end
	return rest
end

-- PoB's item tooltip, including its stat comparison. With `text` it previews unsaved edits: PoB's
-- calculator puts that item into `slot` (repSlotName/repItem) and compares it with the current build.
function handlers.itemTooltip(args)
	local item = args.text and parseItem(args.text) or itemById(args.id)
	local tooltip = new("Tooltip"):Tooltip()
	build.itemsTab:AddItemTooltip(tooltip, item, args.slot and build.itemsTab.slots[args.slot] or nil)
	-- Optional comparison with another version of the item in the same slot (args.compareTo): PoB's
	-- calculator puts each one in the slot (repSlotName/repItem, as AddItemTooltip does for the
	-- equipped item) and PoB's own comparison lists the difference. The build itself isn't changed.
	local lines = { }
	for _, line in ipairs(tooltipLines(tooltip)) do
		-- drop PoB's keyboard hint ("Press Ctrl+D ... to disable stat differences"); it doesn't apply here
		if not (line.text and (line.text:find("Ctrl%+D"))) then table.insert(lines, line) end
	end
	local other = args.compareTo and build.itemsTab.items[tonumber(args.compareTo)]
	if other and other ~= item and args.slot then
		local calcFunc = build.calcsTab:GetMiscCalculator()
		local withOther = calcFunc({ repSlotName = args.slot, repItem = other })
		local withThis = calcFunc({ repSlotName = args.slot, repItem = item })
		-- copies share a name, so the UI passes its version label (e.g. "v3") to tell them apart
		local header = "^7Compared with " .. colorCodes[other.rarity] .. other.name
			.. (args.compareLabel and (" · " .. tostring(args.compareLabel)) or "") .. "^7 (selected):"
		local compare = new("Tooltip"):Tooltip()
		if build:AddStatComparesToTooltip(compare, withOther, withThis, header) == 0 then
			compare:AddLine(14, header .. " ^8no stat changes")
		end
		-- put it before PoB's (often long) comparison with the equipped item, so it's always in view
		local at = #lines + 1
		for i, line in ipairs(lines) do
			if line.text and line.text:find("will give you") then at = i break end
		end
		local section = tooltipLines(compare)
		table.insert(section, { sep = true })
		for i = #section, 1, -1 do table.insert(lines, at, section[i]) end
	end
	-- PoB puts granted skills' tooltips in child tooltips, which the UI shows while Shift is held
	-- (only filled while Shift is down, so build a second tooltip pretending it is)
	local skills
	if item.grantedSkills and #item.grantedSkills > 0 then
		local keyDown, shifted = IsKeyDown, new("Tooltip"):Tooltip()
		IsKeyDown = function(key) return key == "SHIFT" or keyDown(key) end
		local ok, err = pcall(build.itemsTab.AddItemTooltip, build.itemsTab, shifted, item, args.slot and build.itemsTab.slots[args.slot] or nil)
		IsKeyDown = keyDown
		assert(ok, err)
		for _, child in ipairs(shifted.childTooltips or { }) do
			if #child.lines > 0 then
				skills = skills or { }
				table.insert(skills, tooltipLines(child))
			end
		end
	end
	return { lines = groupAffixes(item, lines), rarity = item.rarity, skills = skills }
end

-- The main skill's stats as they would be with this item (saved id or edited text) in `slot`: PoB's
-- calculator environment with the item swapped in. The build itself isn't changed.
local withStat -- defined with the item suggestions

function handlers.previewStats(args)
	local item = args.text and parseItem(args.text) or itemById(args.id)
	-- suggested stats picked together, added to that item one by one
	if args.add and args.add[1] then
		local raw = args.text or item:BuildRaw()
		for _, line in ipairs(args.add) do raw = withStat(raw, line) or raw end
		item = parseItem(raw)
	end
	local calcs = build.calcsTab.calcs
	local env = calcs.initEnv(build, "CALCULATOR", { repSlotName = args.slot, repItem = item })
	calcs.perform(env)
	local stats = pickStats(MAIN_SKILL_STATS, env.player)
	for _, row in ipairs(pickSkillInfo(env.player)) do table.insert(stats, row) end
	return { mainSkillStats = stats }
end

-- Replace an item with edited text, keeping its id so the slots it's equipped in keep it.
function handlers.saveItem(args)
	local id = itemById(args.id).id
	parseItem(args.text) -- validate first: a bad edit must not replace a working item
	local itemsTab = build.itemsTab
	itemsTab:CreateDisplayItemFromRaw(args.text)
	itemsTab.displayItem.id = id
	itemsTab:AddDisplayItem()
	recalc()
	return summary()
end

function handlers.addItemVersion(args)
	return addItemFromText(args.text)
end

function handlers.copyItem(args)
	return addItemFromText(itemById(args.id):BuildRaw())
end

-- Equip (or with no id, empty) a gear slot, as the slot's dropdown does.
function handlers.equipItem(args)
	local itemsTab = build.itemsTab
	local slot = itemsTab.slots[args.slot]
	assert(slot and not slot.nodeId, "no gear slot " .. tostring(args.slot))
	local id = tonumber(args.id) or 0
	if id ~= 0 then
		assert(itemsTab:IsItemValidForSlot(itemById(id), args.slot), "that item doesn't fit " .. slot.label)
	end
	slot:SetSelItemId(id)
	itemsTab:PopulateSlots()
	itemsTab:AddUndoState()
	build.buildFlag = true
	recalc()
	return summary()
end

function handlers.deleteItem(args)
	build.itemsTab:DeleteItem(itemById(args.id))
	recalc()
	return summary()
end

-- Every item of the build, equipped or not. Jewels stay: they belong to the passive tree,
-- and deleting one unallocates the passives that depend on it.
function handlers.removeAllItems()
	local doomed = { }
	for _, item in pairs(build.itemsTab.items) do
		if item.type ~= "Jewel" then table.insert(doomed, item) end
	end
	for _, item in ipairs(doomed) do build.itemsTab:DeleteItem(item, true) end
	build.itemsTab:PopulateSlots()
	build.itemsTab:AddUndoState()
	recalc()
	return summary()
end

function handlers.addSkill(args)
	assert(type(args.text) == "string" and args.text ~= "", "args.text must be a skill line, e.g. 'Spark 20/0  1'")
	local before = #build.skillsTab.socketGroupList
	build.skillsTab:PasteSocketGroup(args.text)
	assert(#build.skillsTab.socketGroupList > before, "PoB could not parse that skill")
	recalc()
	return summary()
end

-- ---- Skills: every edit goes through the handler of the matching SkillsTab / sidebar control,
-- ---- so PoB's own rules (level limits, locked weapon sets, item-granted skills) apply.

local function skillGroup(index)
	local group = build.skillsTab.socketGroupList[tonumber(index)]
	assert(group, "no skill group " .. tostring(index))
	return group
end

-- Point the Skills tab's editor controls at this group, as selecting it in PoB's list does.
local function editGroup(index)
	local group = skillGroup(index)
	build.skillsTab:SetDisplayGroup(group)
	return group
end

local function gemSlot(group, gemIndex)
	assert(group.gemList[tonumber(gemIndex)], "no gem " .. tostring(gemIndex))
	return build.skillsTab.gemSlots[tonumber(gemIndex)]
end

local function setCheckBox(ctrl, state, what)
	assert(ctrl:IsEnabled(), what .. " can't be changed for this skill")
	ctrl.state = state
	ctrl.changeFunc(state)
end

-- Searchable gem catalogue for the UI (static): the PoE2 gems PoB's own gem picker offers by default
-- (GemSelectControl:PopulateGemList / FilterSupport): no item- or tree-granted effects, no legacy gems.
function handlers.gems()
	local gems = { }
	for id, gem in pairs(build.data.gems) do
		local effect = gem.grantedEffect or { }
		if not effect.fromItem and not effect.fromTree and not effect.legacy then
			table.insert(gems, {
				id = id, name = gem.name, support = isSupport(gem), attr = gemAttr(gem),
				type = gem.gemType, tags = gem.tagString, maxLevel = gem.naturalMaxLevel,
				lineage = effect.isLineage or nil,
			})
		end
	end
	table.sort(gems, function(a, b) return a.name < b.name end)
	return gems
end

function handlers.addSkillGroup(args)
	assert(build.data.gems[args.gemId], "unknown gem")
	-- as SkillListControl's "New" button, then picking the gem in its first slot
	local group = { label = "", enabled = true, gemList = { } }
	table.insert(build.skillsTab.socketGroupList, group)
	build.skillsTab:SetDisplayGroup(group)
	build.skillsTab.gemSlots[1].nameSpec.gemChangeFunc(args.gemId, true, false, true)
	recalc()
	return summary()
end

function handlers.removeSkillGroup(args)
	local index = tonumber(args.group)
	local group = skillGroup(index)
	assert(not group.source, "this skill comes from an item and can't be removed")
	removeGroupAt(index) -- the UI confirms
	build.skillsTab:AddUndoState()
	recalc()
	return summary()
end

-- Every skill except those granted by items, which go with their item.
function handlers.removeAllSkills()
	for i = #build.skillsTab.socketGroupList, 1, -1 do
		if not build.skillsTab.socketGroupList[i].source then removeGroupAt(i) end
	end
	build.skillsTab:AddUndoState()
	recalc()
	return summary()
end

function handlers.setSkillGroup(args)
	local group = editGroup(args.group)
	local c = build.skillsTab.controls
	if args.enabled ~= nil then setCheckBox(c.groupEnabled, args.enabled, "Enabled") end
	if args.set1 ~= nil then setCheckBox(c.set1Enabled, args.set1, "Weapon set 1") end
	if args.set2 ~= nil then setCheckBox(c.set2Enabled, args.set2, "Weapon set 2") end
	if args.label ~= nil then c.groupLabel:SetText(tostring(args.label), true) end
	recalc()
	return summary()
end

function handlers.addGem(args)
	local group = editGroup(args.group)
	assert(build.data.gems[args.gemId], "unknown gem")
	-- the Skills tab always keeps one empty gem slot after the last gem
	build.skillsTab.gemSlots[#group.gemList + 1].nameSpec.gemChangeFunc(args.gemId, true, false, true)
	recalc()
	return summary()
end

function handlers.removeGem(args)
	local group = editGroup(args.group)
	local slot = gemSlot(group, args.gem)
	assert(slot.delete:IsEnabled(), "this gem comes from an item and can't be removed")
	slot.delete.onClick()
	recalc()
	return summary()
end

function handlers.setGem(args)
	local group = editGroup(args.group)
	local slot = gemSlot(group, args.gem)
	if args.level ~= nil then
		assert(slot.level:IsEnabled(), "this gem's level can't be changed")
		slot.level:SetText(tostring(math.floor(tonumber(args.level) or 1)), true)
	end
	if args.quality ~= nil then
		assert(slot.quality:IsEnabled(), "this gem's quality can't be changed")
		slot.quality:SetText(tostring(math.floor(tonumber(args.quality) or 0)), true)
	end
	if args.enabled ~= nil then setCheckBox(slot.enabled, args.enabled, "This gem") end
	recalc()
	return summary()
end

-- Gem hover text from PoB's own gem tooltip (Classes/GemTooltip): for a socketed gem it uses the
-- build's real values (level incl. supports/gear, quality, cost, reservation); for a catalogue gem
-- (args.gemId) it shows the gem at max level, 0% quality, like the gem picker does.
local gemTooltipModule = LoadModule("Classes/GemTooltip")


function handlers.gemTooltip(args)
	local gem
	if args.group then
		gem = skillGroup(args.group).gemList[tonumber(args.gem)]
		assert(gem and gem.gemData, "no such gem")
	else
		local data = build.data.gems[args.gemId]
		assert(data, "unknown gem")
		gem = { gemData = data, gemId = args.gemId, nameSpec = data.name, level = data.naturalMaxLevel, quality = 0, enabled = true, count = 1 }
	end
	local tooltip = new("Tooltip"):Tooltip()
	gemTooltipModule.AddGemTooltip(tooltip, build, gem, { })
	return { lines = tooltipLines(tooltip), lineage = gem.gemData.grantedEffect.isLineage or nil }
end

-- Main skill: which group and which of its active skills, as the sidebar's first two dropdowns do.
function handlers.setMainSkill(args)
	local index = tonumber(args.group or args.index)
	local group = skillGroup(index)
	build.mainSocketGroup = index
	if args.skill then
		group.mainActiveSkill = tonumber(args.skill)
	end
	build.modFlag = true
	build.buildFlag = true
	recalc()
	return summary()
end

-- Options of the current main skill; same controls as the sidebar, so only shown ones can be set.
local MAIN_DROPDOWNS = { statSet = "statSet", part = "mainSkillPart", minion = "mainSkillMinion", minionSkill = "mainSkillMinionSkill" }
local MAIN_COUNTS = { stages = "mainSkillStageCount", mines = "mainSkillMineCount" }

function handlers.setMainSkillOption(args)
	local c = build.controls
	if MAIN_DROPDOWNS[args.option] then
		local ctrl = c[MAIN_DROPDOWNS[args.option]]
		local i = tonumber(args.value)
		assert(ctrl:IsShown() and ctrl.list[i], "that option isn't available for this skill")
		ctrl.selIndex = i
		ctrl.selFunc(i, ctrl.list[i])
	elseif MAIN_COUNTS[args.option] then
		local ctrl = c[MAIN_COUNTS[args.option]]
		assert(ctrl:IsShown(), "that option isn't available for this skill")
		ctrl:SetText(tostring(math.max(0, math.floor(tonumber(args.value) or 0))), true)
	else
		error("unknown option " .. tostring(args.option))
	end
	recalc()
	return summary()
end

-- DPS of every enabled group as if it were the main skill, via PoB's calculator override
-- (the same one Full DPS uses: mainSocketGroup + that group's weapon set). Doesn't change the build.
-- Facts for judging a build: every skill's damage against a pinnacle boss and against normal monsters,
-- with its reach. PoB has no bossing or clearing rating, so none is made up here.
-- shortcut: each group counts with its currently selected skill only.
function handlers.encounter()
	local input = build.configTab.input
	local chosen = input.enemyIsBoss
	local rows, byGroup = { }, { }
	local function pass(enemy, key)
		input.enemyIsBoss = enemy
		build.configTab:BuildModList()
		local calcFunc = build.calcsTab:GetMiscCalculator()
		for i, group in ipairs(build.skillsTab.socketGroupList) do
			if group.enabled ~= false and group.displaySkillList and group.displaySkillList[1] then
				local out = calcFunc({ mainSocketGroup = i, weaponSet = group.usingSkillSet }, false)
				local dps = out.CombinedDPS or out.TotalDPS
				if dps and dps >= 1 then
					local row = byGroup[i]
					if not row then
						local effect = group.displaySkillList[group.mainActiveSkill or 1].activeEffect
						row = {
							name = effect.grantedEffect.name,
							gemId = effect.srcInstance and effect.srcInstance.gemId,
							area = out.AreaOfEffectRadiusMetres, projectiles = out.ProjectileCount,
							pierce = out.PierceCountString, fork = out.ForkCountString, chain = out.ChainMaxString,
						}
						byGroup[i] = row
						table.insert(rows, row)
					end
					row[key] = dps
				end
			end
		end
	end
	local ok, err = pcall(function()
		pass("Pinnacle", "boss")
		pass("None", "normal")
	end)
	-- put the build's own enemy setting back, whatever happened
	input.enemyIsBoss = chosen
	build.configTab:BuildModList()
	recalc()
	assert(ok, err)
	return rows
end

-- Supports that would raise the main skill's DPS, tried one at a time the way PoB's gem picker ranks
-- them (GemSelectControl:CalcOutputWithThisGem). With all five sockets full they replace the support
-- that adds the least. shortcut: only that one support is tried for replacement, and mana/spirit cost
-- and attribute requirements are not weighed; try every socket if the advice proves too narrow.
local function supportInstance(data)
	return {
		level = build.skillsTab:ProcessGemLevel(data), quality = build.skillsTab.defaultGemQuality or 0,
		count = 1, enabled = true, enableGlobal1 = true, enableGlobal2 = true,
		gemId = data.id, nameSpec = data.name, skillId = data.grantedEffectId, gemData = data,
	}
end

-- The main skill's stats as they would be with a suggested support; the build isn't changed.
function handlers.previewSupport(args)
	local group = skillGroup(args.group)
	local original, list, supports = group.gemList, { }, 0
	for _, gem in ipairs(original) do
		table.insert(list, gem)
		if isSupport(gem.gemData) then supports = supports + 1 end
	end
	local limit, own = math.max(5, supports), #list
	-- the first socket freed is the one the cards name, so one pick previews what applying it does
	local replace = tonumber(args.replace)
	if replace and list[replace] then
		table.remove(list, replace)
		own, supports = own - 1, supports - 1
	end
	for _, gemId in ipairs(args.gemIds) do
		table.insert(list, supportInstance((assert(build.data.gems[gemId], "unknown gem"))))
		supports = supports + 1
	end
	local stats
	local ok, err = pcall(function()
		-- further picks with no socket left push out more of the skill's own supports, weakest first
		local calcFunc = supports > limit and build.calcsTab:GetMiscCalculator()
		while supports > limit do
			local drop, best = nil, -1
			for i = 1, own do
				if isSupport(list[i].gemData) then
					local without = copyTable(list, true)
					table.remove(without, i)
					group.gemList = without
					local out = calcFunc({ mainSocketGroup = args.group, weaponSet = group.usingSkillSet }, false)
					local dps = (out.Minion and out.Minion.CombinedDPS) or out.CombinedDPS or out.TotalDPS or 0
					if dps > best then drop, best = i, dps end
				end
			end
			if not drop then break end
			table.remove(list, drop)
			own, supports = own - 1, supports - 1
		end
		group.gemList = list
		local calcs = build.calcsTab.calcs
		local env = calcs.initEnv(build, "CALCULATOR")
		calcs.perform(env)
		stats = pickStats(MAIN_SKILL_STATS, env.player)
		for _, row in ipairs(pickSkillInfo(env.player)) do table.insert(stats, row) end
	end)
	group.gemList = original
	recalc()
	assert(ok, err)
	return { mainSkillStats = stats }
end

function handlers.supportSuggestions()
	local index = build.mainSocketGroup
	local group = build.skillsTab.socketGroupList[index]
	local skills = group and group.displaySkillList
	if not (group and group.enabled ~= false and skills and skills[1]) then return { } end
	local calcFunc = build.calcsTab:GetMiscCalculator()
	local original = group.gemList
	local function dpsWith(list)
		group.gemList = list
		local out = calcFunc({ mainSocketGroup = index, weaponSet = group.usingSkillSet }, false)
		return (out.Minion and out.Minion.CombinedDPS) or out.CombinedDPS or out.TotalDPS or 0
	end
	local function without(drop)
		local list = { }
		for i, gem in ipairs(original) do
			if i ~= drop then table.insert(list, gem) end
		end
		return list
	end
	local result
	local ok, err = pcall(function()
		local base = dpsWith(original)
		if base < 1 then return end
		local supports, weakest, weakestDps = 0, nil, -1
		for i, gem in ipairs(original) do
			if isSupport(gem.gemData) then
				supports = supports + 1
				local dps = dpsWith(without(i))
				if dps > weakestDps then weakest, weakestDps = i, dps end
			end
		end
		local replace = supports >= 5 and weakest or nil
		local kept = without(replace)
		-- what can't be added: a gem or gem family already in this skill, a lineage gem used elsewhere
		local taken, families, lineage = { }, { }, { }
		for _, gem in ipairs(kept) do
			if gem.gemData then
				for _, family in ipairs(gem.gemData.grantedEffect.gemFamily or { }) do families[family] = true end
			end
		end
		for _, other in ipairs(build.skillsTab.socketGroupList) do
			for _, gem in ipairs(other == group and { } or other.gemList) do
				if gem.gemData then lineage[gem.gemData.name] = true end
			end
		end
		-- a support already in the skill is no suggestion, in any tier, the one being replaced included
		local function tierless(name) return name:match("^(.-) [IV]+$") or name end
		for _, gem in ipairs(original) do
			if gem.gemData then taken[tierless(gem.gemData.name)] = true end
		end
		local function allowed(data)
			local effect = data.grantedEffect
			if not (effect and effect.support) or effect.fromItem or effect.fromTree or effect.legacy then return false end
			if taken[tierless(data.name)] or (effect.isLineage and lineage[data.name]) then return false end
			local first = effect.levels and effect.levels[1]
			if first and (first.levelRequirement or 0) > build.characterLevel then return false end
			for _, family in ipairs(effect.gemFamily or { }) do
				if families[family] then return false end
			end
			for _, skill in ipairs(skills) do
				if calcLib.canGrantedEffectSupportActiveSkill(effect, skill) then return true end
			end
			return false
		end
		-- tiers of one support ("Ambrosia II", "Ambrosia III") count as one: only the highest usable is tried
		local tiers, best = { I = 1, II = 2, III = 3, IV = 4, V = 5 }, { }
		for id, data in pairs(build.data.gems) do
			if allowed(data) then
				local base, numeral = data.name:match("^(.-) ([IV]+)$")
				local key, tier = base or data.name, tiers[numeral] or 0
				if not best[key] or tier > best[key].tier then best[key] = { id = id, data = data, tier = tier } end
			end
		end
		local candidates = { }
		for _, candidate in pairs(best) do table.insert(candidates, candidate) end
		local rows = { }
		for _, candidate in ipairs(candidates) do
			local data = candidate.data
			local list = copyTable(kept, true)
			table.insert(list, supportInstance(data))
			local gain = (dpsWith(list) / base - 1) * 100
			if gain >= 1 then table.insert(rows, { gemId = candidate.id, name = data.name, gain = gain }) end
		end
		table.sort(rows, function(a, b) return a.gain > b.gain or (a.gain == b.gain and a.name < b.name) end)
		while #rows > 3 do table.remove(rows) end
		if rows[1] then
			result = {
				group = index, skill = skills[group.mainActiveSkill or 1].activeEffect.grantedEffect.name,
				replace = replace and { index = replace, name = original[replace].gemData.name }, rows = rows,
			}
		end
	end)
	-- put the build's own gems back, whatever happened
	group.gemList = original
	recalc()
	assert(ok, err)
	return result or { }
end

-- Put a suggested support in the skill, in place of `replace` when its sockets are full.
function handlers.applySupport(args)
	assert(build.data.gems[args.gemId], "unknown gem")
	if args.replace then handlers.removeGem({ group = args.group, gem = args.replace }) end
	return handlers.addGem({ group = args.group, gemId = args.gemId })
end

-- What the passive and item advice improves: the main skill's DPS, or how much damage the character takes
-- before dying (PoB's effective hit pool).
local function worth(out, by)
	if by == "survival" then return out.TotalEHP or 0 end
	return (out.Minion and out.Minion.CombinedDPS) or out.CombinedDPS or out.TotalDPS or 0
end

-- The three best passive paths of up to five points, by gain per point, as PoB's node power does it
-- (CalcsTab:PowerBuilder) but for whole paths. Suggested paths don't share passives.
function handlers.passiveSuggestions(args)
	-- one plain calculation per path: PoB's misc calculator also rolls up Full DPS here, many times slower
	local calcs = build.calcsTab.calcs
	local function output(override)
		local env = calcs.initEnv(build, "CALCULATOR", override)
		env.override = override
		calcs.perform(env)
		return env.player.output
	end
	local base = worth(output({ }), args.by)
	if base < 1 then return { } end
	local found = { }
	for id, node in pairs(build.spec.nodes) do
		local path = node.path
		if not node.alloc and path and #path >= 1 and #path <= 5 and not node.ascendancyName and not node.isAttribute
			and node.modKey ~= "" and (node.type == "Normal" or node.type == "Notable" or node.type == "Keystone") then
			local add, ids = { }, { }
			for _, step in ipairs(path) do
				add[step] = true
				table.insert(ids, step.id)
			end
			local gain = (worth(output({ addNodes = add }), args.by) / base - 1) * 100
			if gain >= 0.5 then table.insert(found, { id = id, name = node.dn, gain = gain, points = #path, path = ids }) end
		end
	end
	recalc()
	table.sort(found, function(a, b)
		local x, y = a.gain / a.points, b.gain / b.points
		if x ~= y then return x > y end
		return a.id < b.id
	end)
	local rows, used = { }, { }
	for _, row in ipairs(found) do
		local free = true
		for _, id in ipairs(row.path) do free = free and not used[id] end
		if free then
			for _, id in ipairs(row.path) do used[id] = true end
			table.insert(rows, row)
			if #rows == 3 then break end
		end
	end
	-- picked by gain per point, listed by total gain
	table.sort(rows, function(x, y) return x.gain > y.gain end)
	return rows
end

local function rollSum(line)
	local sum = 0
	mapRolls(line, function(_, _, hi) sum = sum + hi; return "" end)
	return sum
end

-- `raw` with the stat `line`: appended, or in place of the affix the item already has of it. Nil when that
-- affix already rolls as high. Implicits and runes don't count: an affix stacks with them.
function withStat(raw, line)
	local lines, key, skip, found = { }, modKey(line), nil, false
	for text in (raw .. "\n"):gmatch("([^\n]*)\n") do
		if skip == 0 and not found and modKey(text) == key then
			local have, range = StripEscapes(text):gsub("%b{}", ""), tonumber(text:match("{range:([%d%.]+)}"))
			if range then have = itemLib.applyRange(have, range) end
			if rollSum(line) <= rollSum(have) then return nil end
			text, found = line, true
		elseif skip and skip > 0 then
			skip = skip - 1
		end
		skip = skip or tonumber(text:match("^Implicits: (%d+)"))
		table.insert(lines, text)
	end
	if not found then table.insert(lines, line) end
	return table.concat(lines, "\n")
end

-- The stats that would help most on this item: each one the "add stat" list offers, at its highest roll,
-- added to the item in `slot`, or raising the item's own roll of it. shortcut: ignores the prefix/suffix limit, so a full item may have no room.
function handlers.itemSuggestions(args)
	local item = itemById(args.id)
	local calcs = build.calcsTab.calcs
	local function score(candidate)
		local env = calcs.initEnv(build, "CALCULATOR", { repSlotName = args.slot, repItem = candidate })
		calcs.perform(env)
		return worth(env.player.output, args.by)
	end
	local base = score(item)
	if base < 1 then return { } end
	local raw, rows = item:BuildRaw(), { }
	for _, option in ipairs(handlers.affixOptions(args)) do
		local line = option.label:gsub("%((%-?[%d%.]+)%-(%-?[%d%.]+)%)", "%2")
		local text = withStat(raw, line)
		local ok, changed = pcall(parseItem, text)
		if text and ok then
			local gain = (score(changed) / base - 1) * 100
			if gain >= 0.1 then table.insert(rows, { text = line, gain = gain, item = text }) end
		end
	end
	table.sort(rows, function(a, b) return a.gain > b.gain or (a.gain == b.gain and a.text < b.text) end)
	while #rows > 6 do table.remove(rows) end
	recalc()
	return rows
end

-- Worth of the build with PoB's calculation override (swapped item, extra passives).
local function worthWith(override, by)
	local calcs = build.calcsTab.calcs
	local env = calcs.initEnv(build, "CALCULATOR", override)
	env.override = override
	calcs.perform(env)
	return worth(env.player.output, by)
end

-- The runes and soul cores that would help most on this item, each tried in every socket on its own.
-- shortcut: one socket changes at a time, so filling several with the same rune isn't ranked.
function handlers.runeSuggestions(args)
	local item = itemById(args.id)
	if (item.itemSocketCount or 0) < 1 then return { } end
	local base = worthWith({ repSlotName = args.slot, repItem = item }, args.by)
	if base < 1 then return { } end
	local raw, rows = item:BuildRaw(), { }
	for _, rune in ipairs(build.itemsTab:GetValidRunesForItem(item)) do
		local count = 0
		for i = 1, item.itemSocketCount do
			if item.runes[i] == rune.name then count = count + 1 end
		end
		local best
		if rune.name ~= "None" and (rune.req or 0) <= build.characterLevel and count < (tonumber(rune.limit) or item.itemSocketCount) then
			local tried = { }
			for i = 1, item.itemSocketCount do
				local old = item.runes[i] or "None"
				if old ~= rune.name and not tried[old] then
					tried[old] = true
					local changed = parseItem(raw)
					changed.runes[i] = rune.name
					changed:UpdateRunes()
					changed:BuildAndParseRaw()
					local gain = (worthWith({ repSlotName = args.slot, repItem = changed }, args.by) / base - 1) * 100
					if gain >= 0.1 and (not best or gain > best.gain) then
						best = { text = rune.name, detail = rune.label .. (old ~= "None" and " · replaces " .. old or ""), gain = gain, item = changed:BuildRaw() }
					end
				end
			end
		end
		if best then table.insert(rows, best) end
	end
	table.sort(rows, function(a, b) return a.gain > b.gain or (a.gain == b.gain and a.text < b.text) end)
	while #rows > 5 do table.remove(rows) end
	recalc()
	return rows
end

-- Tree jewel sockets that are allocated or at most five points away, nearest first.
local function jewelSockets()
	local list = { }
	for nodeId, slot in pairs(build.itemsTab.sockets) do
		local node = build.spec.nodes[nodeId]
		if node and not node.ascendancyName and (node.alloc or (node.path and #node.path >= 1 and #node.path <= 5)) then
			local add, ids = { }, { nodeId }
			for _, step in ipairs(node.alloc and { } or node.path) do
				add[step] = true
				if step.id ~= nodeId then table.insert(ids, step.id) end
			end
			table.insert(list, { slot = slot, node = node, add = add, path = ids, points = node.alloc and 0 or #node.path,
				filled = (build.spec.jewels[nodeId] or 0) ~= 0 })
		end
	end
	table.sort(list, function(a, b)
		if a.points ~= b.points then return a.points < b.points end
		if a.filled ~= b.filled then return b.filled end
		return a.node.id < b.node.id
	end)
	return list
end

-- The stats to look for on a new jewel, each alone on a blank one in the nearest (preferably empty) socket.
-- shortcut: radius jewels are judged as PoB's override sees them.
function handlers.jewelSuggestions(args)
	local socket = jewelSockets()[1]
	if not socket then return { } end

	local stats, byLine = { }, { }
	for _, kind in ipairs({ "Ruby", "Emerald", "Sapphire" }) do
		local text = "Rarity: RARE\nNew Jewel\n" .. kind
		local function score(raw)
			return worthWith({ addNodes = socket.add, repSlotName = socket.slot.slotName, repItem = parseItem(raw) }, args.by)
		end
		local blank = score(text)
		for _, option in ipairs(affixOptions(parseItem(text))) do
			local line = option.label:gsub("%((%-?[%d%.]+)%-(%-?[%d%.]+)%)", "%2")
			if byLine[line] then
				table.insert(byLine[line].bases, kind)
			else
				local gain = blank >= 1 and (score(text .. "\n" .. line) / blank - 1) * 100 or 0
				if gain >= 0.1 then
					byLine[line] = { name = line, gain = gain, bases = { kind } }
					table.insert(stats, byLine[line])
				end
			end
		end
	end
	table.sort(stats, function(a, b) return a.gain > b.gain or (a.gain == b.gain and a.name < b.name) end)
	while #stats > 5 do table.remove(stats) end
	recalc()
	return stats
end

function handlers.skillDps()
	local calcFunc = build.calcsTab:GetMiscCalculator()
	local result = { }
	if not calcFunc then return result end
	for i, group in ipairs(build.skillsTab.socketGroupList) do
		if group.enabled ~= false and group.displaySkillList and group.displaySkillList[1] then
			local out = calcFunc({ mainSocketGroup = i, weaponSet = group.usingSkillSet }, false)
			local dps = out.CombinedDPS or out.TotalDPS
			if dps and dps > 0 then
				result[tostring(i)] = dps
			end
		end
	end
	return result
end

function handlers.setLevel(args)
	local level = math.floor(tonumber(args.level) or 0)
	assert(level >= 1 and level <= 100, "level must be 1-100")
	-- notify=true runs PoB's own handler: sets level, switches to manual mode, rebuilds config mods
	build.controls.characterLevel:SetText(tostring(level), true)
	recalc()
	return summary()
end

-- Static tree geometry for the current tree version. Positions are PoB's own (PassiveTree:ProcessNode).
function handlers.tree()
	local tree = build.spec.tree
	local nodes, edges = { }, { }
	local function shown(node)
		return node and node.x and node.type ~= "OnlyImage" and not node.isProxy and not (node.group and node.group.isProxy)
	end
	for id, node in pairs(tree.nodes) do
		if shown(node) then
			local size = node.targetSize or { }
			-- art choices mirror PassiveTreeView's node drawing; sizes are half-extents (DrawAsset doubles them)
			local overlay, icon = node.overlay, node.icon
			if node.type == "ClassStart" then
				overlay, icon = nil, nil
			elseif node.type == "Socket" or node.containJewelSocket then
				icon = nil -- PoB draws only the socket frame (node.overlay), not the node's icon
			elseif node.type == "AscendClassStart" then
				overlay, icon = { alloc = "AscendancyMiddle", path = "AscendancyMiddle", unalloc = "AscendancyMiddle" }, nil
			end
			table.insert(nodes, {
				id = id, x = node.x, y = node.y, type = node.type, name = node.dn, stats = node.sd,
				asc = node.ascendancyName, attr = node.isAttribute or nil,
				-- group centre + orbit let the UI draw same-orbit links as arcs, like PoB does
				cx = node.group.x * tree.scaleImage, cy = node.group.y * tree.scaleImage, o = node.o, g = node.g,
				icon = icon, size = size.width,
				frame = overlay and { alloc = overlay.alloc, path = overlay.path, unalloc = overlay.unalloc } or nil,
				frameSize = size.overlay and size.overlay.width or nil,
				effect = node.activeEffectImage, effectSize = size.effect and size.effect.width or nil,
			})
			for _, otherId in ipairs(node.linkedId) do
				local other = tree.nodes[otherId]
				-- same skip rules as PassiveTree's connector building
				if id < otherId and shown(other) and node.ascendancyName == other.ascendancyName
					and node.classesStart == nil and other.classesStart == nil then
					-- PoE2 links can curve with their own radius (connection.orbit, signed by side, as in
					-- PassiveTree:BuildConnector); send it as a signed world radius in the link's direction
					local from, to, orbit = id, otherId, 0
					for _, c in ipairs(node.connections or { }) do
						if c.id == otherId then orbit = c.orbit or 0 end
					end
					if orbit == 0 then
						for _, c in ipairs(other.connections or { }) do
							if c.id == id and (c.orbit or 0) ~= 0 then from, to, orbit = otherId, id, c.orbit end
						end
					end
					local radius = orbit ~= 0 and tree.orbitRadii[math.abs(orbit) + 1]
					table.insert(edges, { from, to, radius and radius * tree.scaleImage * (orbit > 0 and 1 or -1) or 0 })
				end
			end
		end
	end
	local classes = { }
	for _, c in ipairs(build.controls.classDrop.list) do
		local ascs = { }
		for _, a in ipairs(c.ascendancies or { }) do
			table.insert(ascs, { id = a.ascendClassId, name = a.label })
		end
		table.insert(classes, { id = c.classId, name = c.label, ascendancies = ascs })
	end

	-- Background art, as placed by PassiveTreeView:Draw (class art + BGTree centre + every ascendancy)
	local s = tree.scaleImage
	local classArt, ascendancyArt = { }, { }
	for classId, class in pairs(tree.classes) do
		local bg = class.background
		if bg then
			local ascImages = { }
			for ascId, asc in pairs(class.classes) do
				if asc.background then ascImages[tostring(ascId)] = asc.background.image end
			end
			classArt[tostring(classId)] = {
				image = bg.image, x = bg.x * s, y = bg.y * s, w = bg.width, h = bg.height,
				centre = bg.bg and bg.bg.width, active = bg.active and bg.active.width,
				startNodeId = class.startNodeId, ascImages = ascImages,
			}
		end
	end
	for name, data in pairs(tree.ascendNameMap) do
		local asc = data.ascendClass
		if asc.background then
			table.insert(ascendancyArt, {
				name = name, image = asc.background.image,
				x = asc.background.x * s, y = asc.background.y * s, w = asc.background.width, h = asc.background.height,
				replace = asc.replace, replaceBy = asc.replaceBy,
			})
		end
	end
	return { version = build.spec.treeVersion, nodes = nodes, edges = edges, classes = classes,
		art = { classes = classArt, ascendancies = ascendancyArt } }
end

local ATTRIBUTE_INDEX = { str = 1, dex = 2, int = 3 } -- PassiveTreeView's processAttributeHotkeys mapping

-- Mirrors a left-click in PassiveTreeView: deallocate if allocated, else allocate along the shortest path.
function handlers.toggleNode(args)
	local spec = build.spec
	local node = spec.nodes[args.id]
	assert(node, "no such node")
	if node.alloc then
		if node.isAttribute then
			spec.hashOverrides[node.id] = nil
		end
		spec:DeallocNode(node)
	else
		assert(not node.ascendancyName or node.ascendancyName == spec.curAscendClassBaseName,
			"that node belongs to another ascendancy; switch ascendancy first")
		assert(node.path, "node is not reachable from your tree")
		if args.attribute then
			-- spec.attributeIndex also decides attribute nodes picked up along the path
			local index = ATTRIBUTE_INDEX[args.attribute]
			assert(index, "attribute must be str, dex or int")
			spec.attributeIndex = index
			if node.isAttribute then
				spec:SwitchAttributeNode(node.id, index)
			end
		end
		spec:AllocNode(node)
	end
	spec:AddUndoState()
	build.buildFlag = true
	recalc()
	return summary()
end

-- Same calls as the ascendancy dropdown in Build.lua.
function handlers.setAscendancy(args)
	assert(build.spec.curClass.classes[args.ascendClassId] or args.ascendClassId == 0, "unknown ascendancy for this class")
	build.spec:SelectAscendClass(args.ascendClassId)
	build.spec:AddUndoState()
	build.buildFlag = true
	recalc()
	return summary()
end

send({ id = 0, ok = true, result = "ready" })

for line in io.stdin:lines() do
	local req, _, decodeErr = json.decode(line)
	if type(req) ~= "table" then
		send({ id = json.null, ok = false, error = "bad JSON: " .. tostring(decodeErr) })
	else
		local handler = handlers[req.cmd]
		if not handler then
			send({ id = req.id, ok = false, error = "unknown cmd: " .. tostring(req.cmd) })
		else
			local ok, result = xpcall(handler, debug.traceback, req.args or { })
			if ok then
				send({ id = req.id, ok = true, result = result })
			else
				send({ id = req.id, ok = false, error = tostring(result) })
			end
		end
	end
end
