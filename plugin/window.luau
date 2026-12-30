--!strict
-- Launches `agy-omp` (OMP-style Tern Surface Protocol UI for Google Antigravity)
-- in a new tab or split at the focused pane's working directory, and keeps
-- running `agy-omp` surfaces synced with Tern's UI locale.

local KV_TERN_UI_LOCALE = "tern_ui_locale"
local HOST_LOCALE_ACT_PREFIX = "agy-host-locale="
local SURFACE_PROBE_DELAYS_MS: { number } = { 150, 450, 1000, 2000, 3500 }
local MAX_SETTINGS_BYTES = 16384

local pushed_surface_by_pane: { [number]: string } = {}
local pane_probe_timers: { [number]: TimerHandle } = {}
local startup_sync_timer: TimerHandle? = nil

-- Map the two integer percentages independently, once per window.
do
	local rules: { string } = {}
	for pct = 0, 100 do
		table.insert(rules, `#widgetbar .wg[data-widget='agy-omp/usage'][data-tone^='h{pct}-']` .. "{--agy-5h:" .. pct .. "%;--agy-native:hidden;--agy-rings:block}")
		table.insert(rules, `#widgetbar .wg[data-widget='agy-omp/usage'][data-tone$='-w{pct}']` .. "{--agy-7d:" .. pct .. "%}")
	end
	tern.css("quota-rings", table.concat(rules, "\n"))
end

local function normalize_locale_tag(raw: any): string?
	if type(raw) ~= "string" then
		return nil
	end
	local trimmed = raw:match("^%s*(.-)%s*$") or raw
	local low = trimmed:lower()
	if low == "" or low == "auto" then
		return nil
	end
	if low:sub(1, 2) == "zh" or low == "chinese" then
		return "zh"
	end
	if low:sub(1, 2) == "en" or low == "english" or low == "c" or low == "posix" or low:sub(1, 2) == "c." then
		return "en"
	end
	return nil
end

local function read_saved_language(): string?
	local xdg = tern.getenv("XDG_CONFIG_HOME")
	local base: string? = if xdg ~= nil and xdg ~= "" then (xdg:gsub("[/\\]+$", "")) else nil
	if base == nil then
		local home = tern.getenv("HOME")
		if home == nil or home == "" then
			home = tern.getenv("USERPROFILE")
		end
		if home ~= nil and home ~= "" then
			base = home:gsub("[/\\]+$", "") .. "/.config"
		end
	end
	if base == nil then
		return nil
	end
	local path = base .. "/agy-omp/settings.json"
	local ok_exists, exists = pcall(tern.fs.exists, path)
	if not ok_exists or not exists then
		return nil
	end
	local ok_read, raw = pcall(tern.fs.read, path, MAX_SETTINGS_BYTES)
	if not ok_read or type(raw) ~= "string" or raw == "" then
		return nil
	end
	local ok_dec, decoded = pcall(tern.json.decode, raw)
	if not ok_dec or type(decoded) ~= "table" then
		return nil
	end
	local lang = (decoded :: { [string]: any }).language
	return normalize_locale_tag(lang)
end

local function resolve_ui_locale(): string
	local saved = read_saved_language()
	if saved ~= nil then
		return saved
	end
	local env_override = normalize_locale_tag(tern.getenv("AGY_OMP_LANG"))
	if env_override ~= nil then
		return env_override
	end
	local ok_loc, host_loc = pcall(tern.i18n.locale)
	if ok_loc then
		local normalized = normalize_locale_tag(host_loc)
		if normalized ~= nil then
			return normalized
		end
	end
	local lc_all = normalize_locale_tag(tern.getenv("LC_ALL"))
	if lc_all ~= nil then
		return lc_all
	end
	local raw_language = tern.getenv("LANGUAGE")
	if type(raw_language) == "string" and raw_language ~= "" then
		for entry in raw_language:gmatch("[^:]+") do
			local val = normalize_locale_tag(entry)
			if val ~= nil then
				return val
			end
		end
	end
	for _, var_name in { "LC_MESSAGES", "LANG" } do
		local val = normalize_locale_tag(tern.getenv(var_name))
		if val ~= nil then
			return val
		end
	end
	return "en"
end

local function msg(key: string): string
	local is_zh = resolve_ui_locale() == "zh"
	if key == "cmd.new_tab" then
		return if is_zh then "新建 Antigravity (OMP 界面) 标签页" else "New Antigravity (OMP UI) tab"
	elseif key == "cmd.split_right" then
		return if is_zh then "在右侧打开 Antigravity (OMP 界面)" else "Open Antigravity (OMP UI) beside"
	elseif key == "cmd.continue_latest" then
		return if is_zh then "继续最近的 Antigravity (OMP 界面) 会话" else "Continue latest Antigravity (OMP UI) session"
	elseif key == "err.open_pane" then
		return if is_zh then "无法打开 agy-omp 窗格" else "Could not open agy-omp pane"
	end
	return key
end

local function now_unix_ms(): number
	local ok, secs = pcall(os.time)
	if ok and type(secs) == "number" then
		return secs * 1000
	end
	return 0
end

local function agy_omp_state_dir(): string?
	local xdg = tern.getenv("XDG_STATE_HOME")
	if xdg ~= nil and xdg ~= "" then
		return xdg:gsub("[/\\]+$", "") .. "/agy-omp"
	end
	local home = tern.getenv("HOME")
	if home == nil or home == "" then
		home = tern.getenv("USERPROFILE")
	end
	if home == nil or home == "" then
		return nil
	end
	return home:gsub("[/\\]+$", "") .. "/.local/state/agy-omp"
end

local function tern_locale_state_path(): string?
	local base = agy_omp_state_dir()
	if base == nil then
		return nil
	end
	return base .. "/tern-locale.json"
end

local function read_tern_locale_file(path: string): string?
	local ok_ex, exists = pcall(tern.fs.exists, path)
	if not ok_ex or not exists then
		return nil
	end
	local ok_read, raw = pcall(tern.fs.read, path, MAX_SETTINGS_BYTES)
	if not ok_read or type(raw) ~= "string" or raw == "" then
		return nil
	end
	local ok_dec, decoded = pcall(tern.json.decode, raw)
	if not ok_dec or type(decoded) ~= "table" then
		return nil
	end
	local loc = (decoded :: { [string]: any }).locale
	if type(loc) ~= "string" then
		return nil
	end
	local trimmed = loc:match("^%s*(.-)%s*$") or loc
	if trimmed == "" then
		return nil
	end
	return trimmed
end

local function persist_tern_ui_locale(raw_locale: string?): ()
	local candidate: string? = raw_locale
	if candidate == nil then
		local ok_loc, host_loc = pcall(tern.i18n.locale)
		if ok_loc and type(host_loc) == "string" then
			candidate = host_loc
		end
	end
	if candidate == nil then
		return
	end
	local trimmed = candidate:match("^%s*(.-)%s*$") or candidate
	if trimmed == "" then
		return
	end

	local updated_at = now_unix_ms()
	local ok_kv, existing_kv = pcall(tern.kv.get, KV_TERN_UI_LOCALE)
	local kv_matches = ok_kv
		and type(existing_kv) == "table"
		and (existing_kv :: { [string]: any }).locale == trimmed
	if not kv_matches then
		pcall(tern.kv.set, KV_TERN_UI_LOCALE, {
			locale = trimmed,
			updatedAt = updated_at,
		})
	end

	local state_dir = agy_omp_state_dir()
	local state_path = tern_locale_state_path()
	if state_dir == nil or state_path == nil then
		return
	end
	if read_tern_locale_file(state_path) == trimmed then
		return
	end
	local ok_dir, dir_exists = pcall(tern.fs.exists, state_dir)
	if not ok_dir or not dir_exists then
		pcall(tern.fs.mkdir, state_dir)
	end
	local ok_enc, encoded = pcall(tern.json.encode, {
		locale = trimmed,
		updatedAt = updated_at,
	})
	if ok_enc and type(encoded) == "string" then
		pcall(tern.fs.write, state_path, encoded)
	end
end

local function sanitize_locale_tag(raw: any): string?
	if type(raw) ~= "string" then
		return nil
	end
	local trimmed = raw:match("^%s*(.-)%s*$") or raw
	if #trimmed < 2 or #trimmed > 35 then
		return nil
	end
	if trimmed:match("^[%w_%-%.]+$") == nil then
		return nil
	end
	if normalize_locale_tag(trimmed) == nil then
		return nil
	end
	return trimmed
end

local function current_tern_ui_locale(override_locale: string?): string?
	if override_locale ~= nil then
		return sanitize_locale_tag(override_locale)
	end
	local ok_loc, host_loc = pcall(tern.i18n.locale)
	if ok_loc then
		return sanitize_locale_tag(host_loc)
	end
	return nil
end

local function append_host_locale_flag(cmd: string, locale_tag: string?): string
	if locale_tag == nil or cmd:find("--host-locale", 1, true) ~= nil then
		return cmd
	end
	return cmd .. " --host-locale " .. locale_tag
end

local function cancel_probe_timer(pane_id: number): ()
	local existing = pane_probe_timers[pane_id]
	if existing ~= nil then
		pane_probe_timers[pane_id] = nil
		pcall(function()
			existing:cancel()
		end)
	end
end

local function line_looks_like_agy_omp(line: string?): boolean
	if type(line) ~= "string" or line == "" then
		return false
	end
	local low = line:lower()
	return low:find("agy-omp", 1, true) ~= nil
		or low:find("agy_omp", 1, true) ~= nil
		or low:find("src/index.ts", 1, true) ~= nil
		or low:find("agy-omp.js", 1, true) ~= nil
end

local function pane_may_be_agy_omp(pane: PaneInfo): boolean
	if pane.kind ~= nil and pane.kind ~= "terminal" and pane.kind ~= "agent" then
		return false
	end
	if pane.exited ~= nil then
		return false
	end
	if pane.kind == "terminal" and pane.at_prompt == true and pane.running == nil and pane.busy ~= true then
		return false
	end
	return true
end

local function inspect_agy_omp_surface(cx: WindowCx, pane_id: number, pane_info: PaneInfo?): (string?, string?)
	local ok_surf, surf = pcall(function()
		return cx.session:surface(pane_id, { depth = 0, nodes = 1 })
	end)
	if not ok_surf or type(surf) ~= "table" then
		return nil, nil
	end
	local tree = surf :: SurfaceTree
	local meta = tree.surface
	if type(meta) ~= "table" then
		return nil, nil
	end
	local surf_id = meta.id
	if surf_id ~= "acp" and surf_id ~= "splash" then
		return nil, nil
	end

	local is_agy = meta.title == "Antigravity"
		or (pane_info ~= nil and type(pane_info.title) == "string" and pane_info.title:find("Antigravity", 1, true) ~= nil)
		or (pane_info ~= nil and line_looks_like_agy_omp(pane_info.program))
		or (pane_info ~= nil and pane_info.running ~= nil and line_looks_like_agy_omp(pane_info.running.line))
	if not is_agy then
		return nil, nil
	end

	local target_id = "main"
	if type(tree.main) == "table" then
		local main_id = (tree.main :: TspNode).id
		if type(main_id) == "string" and main_id ~= "" then
			target_id = main_id
		end
	end
	return surf_id, target_id
end

local function try_push_locale_to_pane(
	cx: WindowCx,
	pane_id: number,
	raw_locale: string?,
	force: boolean?,
	pane_info: PaneInfo?
): boolean
	local locale_tag = current_tern_ui_locale(raw_locale)
	if locale_tag == nil then
		return false
	end

	local info = pane_info
	if info == nil then
		local ok_pane, fetched = pcall(function()
			return cx.session:pane(pane_id)
		end)
		if not ok_pane then
			return false
		end
		info = fetched
	end
	if info == nil or not pane_may_be_agy_omp(info) then
		return false
	end

	local surf_id, target_id = inspect_agy_omp_surface(cx, pane_id, info)
	if surf_id == nil or target_id == nil then
		return false
	end

	local cache_key = surf_id .. "|" .. locale_tag
	if not force and pushed_surface_by_pane[pane_id] == cache_key then
		return true
	end

	local ok_ev = pcall(function()
		cx.session:event(pane_id, {
			ev = "action",
			sf = surf_id,
			id = target_id,
			act = HOST_LOCALE_ACT_PREFIX .. locale_tag,
			value = locale_tag,
		})
	end)
	if ok_ev then
		pushed_surface_by_pane[pane_id] = cache_key
		return true
	end
	return false
end

local function sync_locale_to_all_panes(cx: WindowCx, raw_locale: string?, force: boolean?): ()
	local locale_tag = current_tern_ui_locale(raw_locale)
	if locale_tag == nil then
		return
	end
	local seen: { [number]: boolean } = {}
	local ok_panes, panes = pcall(function()
		return cx.session:panes()
	end)
	if ok_panes and type(panes) == "table" then
		for _, pane in panes :: { PaneInfo } do
			seen[pane.pane] = true
			if pane_may_be_agy_omp(pane) then
				try_push_locale_to_pane(cx, pane.pane, locale_tag, force, pane)
			end
		end
	end
	local ok_hosts, hosts = pcall(function()
		return cx.hosts:list()
	end)
	if ok_hosts and type(hosts) == "table" then
		for _, host in hosts :: { ManagedHost } do
			if type(host.panes) == "table" then
				for _, pane_id in host.panes do
					if type(pane_id) == "number" and not seen[pane_id] then
						seen[pane_id] = true
						try_push_locale_to_pane(cx, pane_id, locale_tag, force, nil)
					end
				end
			end
		end
	end
end

local function schedule_pane_locale_probe(pane_id: number, attempt_idx: number): ()
	cancel_probe_timer(pane_id)
	local delay_ms = SURFACE_PROBE_DELAYS_MS[attempt_idx]
	if delay_ms == nil then
		return
	end
	pane_probe_timers[pane_id] = tern.timer(delay_ms, function(timer_cx: WindowCx?): ()
		pane_probe_timers[pane_id] = nil
		if timer_cx == nil then
			return
		end
		local ui_loc = current_tern_ui_locale(nil)
		if ui_loc == nil then
			return
		end
		local ok_pane, info = pcall(function()
			return timer_cx.session:pane(pane_id)
		end)
		if not ok_pane or info == nil or not pane_may_be_agy_omp(info) then
			return
		end
		try_push_locale_to_pane(timer_cx, pane_id, ui_loc, false, info)
		if pushed_surface_by_pane[pane_id] == ("acp|" .. ui_loc) then
			return
		end
		schedule_pane_locale_probe(pane_id, attempt_idx + 1)
	end)
end

local function focused_cwd(cx: WindowCx): string?
	local id = cx.session:focused()
	if id == nil then
		return nil
	end
	for _, pane in cx.session:panes() do
		if pane.pane == id and pane.cwd ~= nil and pane.cwd ~= "" then
			return pane.cwd
		end
	end
	return nil
end

local function launch_agy_omp(cx: WindowCx, how: "tab" | "right", extra_args: string?)
	persist_tern_ui_locale(nil)
	local cwd = focused_cwd(cx)
	local base_cmd = if extra_args ~= nil and extra_args ~= "" then "agy-omp " .. extra_args else "agy-omp"
	local cmd = append_host_locale_flag(base_cmd, current_tern_ui_locale(nil))
	local spec: Launch = {
		cwd = cwd,
		command = cmd,
	}

	if how == "right" then
		local focused = cx.session:focused()
		if focused ~= nil then
			local pane = cx.layout:split(focused, "right", spec)
			if pane ~= nil then
				schedule_pane_locale_probe(pane, 1)
				return
			end
		end
	end

	local pane = cx.layout:new_tab(spec)
	if pane == nil then
		cx:toast("error", "Antigravity OMP", msg("err.open_pane"))
	else
		schedule_pane_locale_probe(pane, 1)
	end
end

tern.command({
	id = "new_tab",
	title = msg("cmd.new_tab"),
	icon = "sparkle",
	group = "Antigravity OMP",
	run = function(cx)
		launch_agy_omp(cx, "tab", nil)
	end,
})

tern.command({
	id = "split_right",
	title = msg("cmd.split_right"),
	icon = "sparkle",
	group = "Antigravity OMP",
	run = function(cx)
		launch_agy_omp(cx, "right", nil)
	end,
})

tern.command({
	id = "continue_latest",
	title = msg("cmd.continue_latest"),
	icon = "history",
	group = "Antigravity OMP",
	run = function(cx)
		launch_agy_omp(cx, "tab", "--continue")
	end,
})

local function cancel_startup_sync_timer(): ()
	if startup_sync_timer ~= nil then
		local prev_timer = startup_sync_timer
		startup_sync_timer = nil
		pcall(function()
			prev_timer:cancel()
		end)
	end
end

local function schedule_startup_sync(delay_ms: number): ()
	cancel_startup_sync_timer()
	startup_sync_timer = tern.timer(delay_ms, function(timer_cx: WindowCx?): ()
		startup_sync_timer = nil
		if timer_cx ~= nil then
			persist_tern_ui_locale(nil)
			sync_locale_to_all_panes(timer_cx, nil, false)
		end
	end)
end

persist_tern_ui_locale(nil)
schedule_startup_sync(250)

tern.on("window_start", function(cx: WindowCx): ()
	persist_tern_ui_locale(nil)
	sync_locale_to_all_panes(cx, nil, false)
	schedule_startup_sync(600)
end)

tern.on("locale", function(ev: LocaleEvent, cx: WindowCx): ()
	persist_tern_ui_locale(ev.locale)
	sync_locale_to_all_panes(cx, ev.locale, true)
end)

tern.on("focus", function(ev: FocusEvent, cx: WindowCx): ()
	local ui_loc = current_tern_ui_locale(nil)
	if ui_loc == nil then
		return
	end
	if pushed_surface_by_pane[ev.pane] == ("acp|" .. ui_loc) then
		return
	end
	try_push_locale_to_pane(cx, ev.pane, ui_loc, false, nil)
end)

tern.on("title", function(ev: TitleEvent, cx: WindowCx): ()
	if type(ev.title) ~= "string" or ev.title:find("Antigravity", 1, true) == nil then
		return
	end
	try_push_locale_to_pane(cx, ev.pane, nil, false, nil)
end)

tern.on("agent_state", function(ev: AgentStateEvent, cx: WindowCx): ()
	if ev.new == "exited" then
		pushed_surface_by_pane[ev.pane] = nil
		cancel_probe_timer(ev.pane)
		return
	end
	local ui_loc = current_tern_ui_locale(nil)
	if ui_loc == nil or pushed_surface_by_pane[ev.pane] == ("acp|" .. ui_loc) then
		return
	end
	try_push_locale_to_pane(cx, ev.pane, ui_loc, false, nil)
end)

tern.on("command_started", function(ev: CommandStartedEvent, _cx: WindowCx): ()
	pushed_surface_by_pane[ev.pane] = nil
	if line_looks_like_agy_omp(ev.line) then
		schedule_pane_locale_probe(ev.pane, 1)
	end
end)

tern.on("command_finished", function(ev: CommandFinishedEvent, _cx: WindowCx): ()
	pushed_surface_by_pane[ev.pane] = nil
	cancel_probe_timer(ev.pane)
end)

tern.on("pane_created", function(ev: { pane: number }, cx: WindowCx): ()
	if try_push_locale_to_pane(cx, ev.pane, nil, false, nil) then
		return
	end
	local ok_pane, info = pcall(function()
		return cx.session:pane(ev.pane)
	end)
	if ok_pane and info ~= nil then
		local looks_like = line_looks_like_agy_omp(info.program)
			or (info.running ~= nil and line_looks_like_agy_omp(info.running.line))
		if looks_like then
			schedule_pane_locale_probe(ev.pane, 1)
		end
	end
end)

tern.on("pane_closed", function(ev: { pane: number }, _cx: WindowCx): ()
	pushed_surface_by_pane[ev.pane] = nil
	cancel_probe_timer(ev.pane)
end)

tern.on("unload", function(_cx: any): ()
	cancel_startup_sync_timer()
	for _, timer_handle in pane_probe_timers do
		pcall(function()
			timer_handle:cancel()
		end)
	end
	pane_probe_timers = {}
end)
