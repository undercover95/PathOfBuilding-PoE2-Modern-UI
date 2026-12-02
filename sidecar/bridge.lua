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
	runCallback("OnFrame")
end

local function summary()
	local stats = { }
	for _, row in ipairs(build.controls.statBox.list) do
		-- rows are { label, value } with PoB colour escapes (^7, ^xRRGGBB); spacer rows have no text
		if row[1] then
			table.insert(stats, { label = row[1], value = row[2] })
		elseif #stats > 0 and stats[#stats].label ~= "" then
			table.insert(stats, { label = "" })
		end
	end

	local items = { }
	for _, slot in ipairs(build.itemsTab.orderedSlots) do
		local item = build.itemsTab.items[slot.selItemId]
		if item and not slot.inactive then
			table.insert(items, { slot = slot.slotName, name = item.name, rarity = item.rarity })
		end
	end

	local skills = { }
	for i, group in ipairs(build.skillsTab.socketGroupList) do
		table.insert(skills, {
			index = i,
			label = group.displayLabel or "?",
			enabled = group.enabled ~= false,
			main = build.mainSocketGroup == i,
		})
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
		className = build.spec.curClassName,
		ascendClassName = build.spec.curAscendClassName,
		level = build.characterLevel,
		stats = stats,
		warnings = build.controls.warnings.lines,
		items = items,
		skills = skills,
	}
end

local handlers = { }

function handlers.ping() return "pong" end

function handlers.summary() return summary() end

function handlers.newBuild()
	newBuild()
	return summary()
end

function handlers.loadXml(args)
	assert(type(args.xml) == "string" and args.xml:find("<PathOfBuilding"), "args.xml must be PoB build XML")
	loadBuildFromXML(args.xml, args.name)
	return summary()
end

function handlers.exportXml()
	return build:SaveDB("export")
end

function handlers.addItem(args)
	assert(type(args.text) == "string" and args.text ~= "", "args.text must be item text")
	build.itemsTab:CreateDisplayItemFromRaw(args.text, true)
	assert(build.itemsTab.displayItem, "PoB could not parse that item")
	build.itemsTab:AddDisplayItem()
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

function handlers.setMainSkill(args)
	assert(build.skillsTab.socketGroupList[args.index], "no skill group at that index")
	build.mainSocketGroup = args.index
	build.buildFlag = true
	recalc()
	return summary()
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
					table.insert(edges, { id, otherId })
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
				replace = asc.replace and true or nil, replaceBy = asc.replaceBy,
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

-- Same calls as the class/ascendancy dropdowns in Build.lua (the "Continue" branch: unconnected nodes are reset).
function handlers.setClass(args)
	assert(build.spec.tree.classes[args.classId], "unknown class")
	build.spec:SelectClass(args.classId)
	build.spec:AddUndoState()
	build.buildFlag = true
	recalc()
	return summary()
end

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
