--!strict
-- Host daemon plugin half for `agy-omp`: mirrors Tern's UI locale into
-- spawned panes (`AGY_OMP_HOST_LOCALE`) and `${XDG_STATE_HOME:-~/.local/state}/agy-omp/tern-locale.json`.
-- Session recovery across daemon restarts and hibernation is handled natively by
-- Tern's OSC 7577 Program Resume Protocol emitted directly by `agy-omp`.

local KV_TERN_UI_LOCALE = "tern_ui_locale"
local MAX_LOCALE_BYTES = 4096
local MAX_SETTINGS_BYTES = 16384
local MAX_CARD_ROWS = 32
local MAX_CARD_TEXT = 200
local INITIAL_POLL_DELAY_MS = 250
local POLL_INTERVAL_MS = 120000
local POLL_TIMEOUT_MS = 20000

local usage_snapshot: { [string]: any }? = nil
local usage_error: string? = nil
local usage_in_flight = false
local usage_updated_at: number? = nil
local next_poll_timer: TimerHandle? = nil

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
	local ok_read, raw = pcall(tern.fs.read, path, MAX_LOCALE_BYTES)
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

local function write_tern_locale_file(locale_tag: string): ()
	local state_dir = agy_omp_state_dir()
	local state_path = tern_locale_state_path()
	if state_dir == nil or state_path == nil then
		return
	end
	if read_tern_locale_file(state_path) == locale_tag then
		return
	end
	local ok_dir, dir_exists = pcall(tern.fs.exists, state_dir)
	if not ok_dir or not dir_exists then
		pcall(tern.fs.mkdir, state_dir)
	end
	local ok_enc, encoded = pcall(tern.json.encode, {
		locale = locale_tag,
		updatedAt = now_unix_ms(),
	})
	if ok_enc and type(encoded) == "string" then
		pcall(tern.fs.write, state_path, encoded)
	end
end

local function resolve_tern_ui_locale(): string?
	local ok_kv, raw_kv = pcall(tern.kv.get, KV_TERN_UI_LOCALE)
	if ok_kv then
		local raw_loc: any = nil
		if type(raw_kv) == "table" then
			raw_loc = (raw_kv :: { [string]: any }).locale
		elseif type(raw_kv) == "string" then
			raw_loc = raw_kv
		end
		if type(raw_loc) == "string" then
			local trimmed = raw_loc:match("^%s*(.-)%s*$") or raw_loc
			if trimmed ~= "" then
				return trimmed
			end
		end
	end
	local path = tern_locale_state_path()
	if path ~= nil then
		return read_tern_locale_file(path)
	end
	return nil
end

local function inject_host_locale_env(spec: SpawnSpec): boolean
	if type(spec.env) ~= "table" then
		return false
	end
	local existing = spec.env["AGY_OMP_HOST_LOCALE"]
	if existing ~= nil and existing ~= "" then
		return false
	end
	local ui_locale = resolve_tern_ui_locale()
	if ui_locale == nil or ui_locale == "" then
		return false
	end
	write_tern_locale_file(ui_locale)
	spec.env["AGY_OMP_HOST_LOCALE"] = ui_locale
	return true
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
	return normalize_locale_tag((decoded :: { [string]: any }).language)
end

local function is_zh_ui(): boolean
	local saved = read_saved_language()
	if saved ~= nil then
		return saved == "zh"
	end
	local env_override = normalize_locale_tag(tern.getenv("AGY_OMP_LANG"))
	if env_override ~= nil then
		return env_override == "zh"
	end
	local ok_loc, host_loc = pcall(tern.i18n.locale)
	if ok_loc then
		local normalized = normalize_locale_tag(host_loc)
		if normalized ~= nil then
			return normalized == "zh"
		end
	end
	local kv_loc = normalize_locale_tag(resolve_tern_ui_locale())
	return kv_loc == "zh"
end

local function truncate_text(raw: any, max_chars: number): string
	local s = if type(raw) == "string" then raw else tostring(raw or "")
	local clean = s:gsub("[\r\n]+", " "):match("^%s*(.-)%s*$") or s
	if #clean <= max_chars then
		return clean
	end
	local ok_len, len = pcall(utf8.len, clean)
	if ok_len and type(len) == "number" then
		if len <= max_chars then
			return clean
		end
		local ok_off, cutoff = pcall(utf8.offset, clean, max_chars)
		if ok_off and type(cutoff) == "number" and cutoff > 1 then
			return clean:sub(1, cutoff - 1) .. "…"
		end
	end
	return clean:sub(1, max_chars - 1) .. "…"
end

local function format_compact_tokens(val: any): string?
	if type(val) ~= "number" or val ~= val or val < 0 then
		return nil
	end
	if val >= 1000000000 then
		return string.format("%.1fB", val / 1000000000):gsub("%.0B$", "B")
	elseif val >= 1000000 then
		return string.format("%.1fM", val / 1000000):gsub("%.0M$", "M")
	elseif val >= 1000 then
		return string.format("%.1fk", val / 1000):gsub("%.0k$", "k")
	end
	return tostring(math.floor(val + 0.5))
end

local function clamp01(val: any): number?
	if type(val) ~= "number" or val ~= val then
		return nil
	end
	if val < 0 then
		return 0
	elseif val > 1 then
		return 1
	end
	return val
end

local function extract_series(raw: any): { number }
	local out: { number } = {}
	if type(raw) == "table" then
		for _, item in raw do
			local clamped = clamp01(item)
			if clamped ~= nil then
				table.insert(out, clamped)
			end
		end
	end
	return out
end

local function bucket_tone(pct: number): string
	if pct <= 10 then
		return "error"
	elseif pct <= 25 then
		return "warn"
	end
	return "accent"
end

local function format_updated_label(zh: boolean): string
	if usage_updated_at == nil then
		return if zh then "状态" else "Status"
	end
	local ok_d, hhmm = pcall(os.date, "%H:%M", usage_updated_at)
	if ok_d and type(hhmm) == "string" and hhmm ~= "" then
		return if zh then ("更新于 " .. hhmm) else ("Updated " .. hhmm)
	end
	return if zh then "状态" else "Status"
end

local function format_turns_summary(summary: any, zh: boolean): string?
	if type(summary) ~= "table" then
		return nil
	end
	local turns = summary.turns
	if type(turns) ~= "number" or turns ~= turns or turns < 0 then
		return nil
	end
	local count = math.floor(turns + 0.5)
	local text = if zh then (tostring(count) .. " 轮") else (tostring(count) .. " turns")
	local tok = format_compact_tokens(summary.totalTokens)
	if tok ~= nil then
		text = text .. " · " .. tok .. " tok"
	end
	return text
end

local function build_card_rows(zh: boolean): { { [string]: any } }
	local rows: { { [string]: any } } = {}
	local reserve_footer = 1
	local max_data_rows = MAX_CARD_ROWS - reserve_footer

	local function push_row(row: { [string]: any }): ()
		if #rows >= max_data_rows then
			return
		end
		table.insert(rows, row)
	end

	local snap = usage_snapshot
	if snap == nil then
		if usage_error ~= nil and usage_error ~= "" then
			push_row({
				id = "error",
				label = if zh then "错误" else "Error",
				text = truncate_text(usage_error, MAX_CARD_TEXT),
				tone = "error",
			})
		else
			push_row({
				id = "loading",
				label = if zh then "状态" else "Status",
				text = if zh then "正在读取用量…" else "Loading usage…",
				tone = "muted",
			})
		end
	else
		local groups = snap.groups
		if type(groups) == "table" then
			for gi, group in groups do
				if type(group) == "table" and type(group.buckets) == "table" then
					local group_name = if type(group.name) == "string" then group.name else ("Group " .. tostring(gi))
					local active_suffix = if group.active == true then (if zh then "（当前）" else " (active)") else ""
					for bi, bucket in group.buckets do
						if type(bucket) == "table" then
							local win = if bucket.window == "5h"
								then (if zh then "5小时" else "5h")
								elseif bucket.window == "weekly"
								then (if zh then "每周" else "wk")
								elseif type(bucket.name) == "string"
								then bucket.name
								else ""
							local rem_pct = if type(bucket.remainingPct) == "number" then math.floor(bucket.remainingPct + 0.5) else nil
							if rem_pct ~= nil then
								local val_text = if zh then ("剩余 " .. tostring(rem_pct) .. "%") else (tostring(rem_pct) .. "% left")
								if type(bucket.resetsIn) == "string" and bucket.resetsIn ~= "" then
									local reset_part = if zh then (bucket.resetsIn .. "后重置") else ("resets in " .. bucket.resetsIn)
									val_text = val_text .. " · " .. reset_part
								end
								local label = if win ~= "" then (group_name .. active_suffix .. " · " .. win) else (group_name .. active_suffix)
								local row: { [string]: any } = {
									id = "q-" .. tostring(gi) .. "-" .. tostring(bi),
									label = truncate_text(label, MAX_CARD_TEXT),
									text = truncate_text(val_text, MAX_CARD_TEXT),
									tone = bucket_tone(rem_pct),
								}
								local meter = clamp01(bucket.remainingFraction)
								if meter ~= nil then
									row.meter = meter
								end
								push_row(row)
							end
						end
					end
				end
			end
		end

		if type(snap.quotaError) == "string" and snap.quotaError ~= "" then
			push_row({
				id = "quota-error",
				label = if zh then "配额" else "Quota",
				text = truncate_text(snap.quotaError, MAX_CARD_TEXT),
				tone = "error",
			})
		end

		if snap.historyAvailable == true then
			local today_text = format_turns_summary(snap.today, zh)
			if today_text ~= nil then
				push_row({
					id = "today",
					label = if zh then "今日" else "Today",
					text = truncate_text(today_text, MAX_CARD_TEXT),
				})
			end
			local week_text = format_turns_summary(snap.total7Days, zh)
			if week_text ~= nil then
				local week_row: { [string]: any } = {
					id = "week",
					label = if zh then "近 7 天" else "Last 7 days",
					text = truncate_text(week_text, MAX_CARD_TEXT),
				}
				local series = extract_series(snap.series)
				if #series > 0 then
					week_row.chart = {
						kind = "bars",
						series = series,
						min = 0,
						max = 1,
					}
				end
				push_row(week_row)
			end
		elseif snap.historyAvailable == false then
			push_row({
				id = "history-error",
				label = if zh then "本地记录" else "History",
				text = if zh then "本地用量记录不可用" else "Local usage history unavailable",
				tone = "muted",
			})
		end

		if usage_error ~= nil and usage_error ~= "" then
			push_row({
				id = "refresh-error",
				label = if zh then "刷新失败" else "Refresh failed",
				text = truncate_text(usage_error, MAX_CARD_TEXT),
				tone = "error",
			})
		end
	end

	table.insert(rows, {
		id = "actions",
		label = format_updated_label(zh),
		text = if usage_in_flight then (if zh then "刷新中…" else "Refreshing…") else "agy-omp",
		tone = "muted",
		actions = {
			{
				id = "refresh",
				label = if zh then "刷新" else "Refresh",
			},
		},
	})

	return rows
end

local function active_group_buckets(snap: { [string]: any }): { { [string]: any } }
	local groups = snap.groups
	if type(groups) ~= "table" then
		return {}
	end
	local fallback: { { [string]: any } }? = nil
	for _, group in groups do
		if type(group) == "table" and type(group.buckets) == "table" and #group.buckets > 0 then
			if group.active == true then
				return group.buckets
			end
			if fallback == nil then
				fallback = group.buckets
			end
		end
	end
	return fallback or {}
end

local function find_bucket_by_window(snap: { [string]: any }, target_window: string): { [string]: any }?
	for _, bucket in active_group_buckets(snap) do
		if type(bucket) == "table" and bucket.window == target_window then
			return bucket
		end
	end
	return nil
end

local function bucket_short_window(bucket: { [string]: any }): string
	if bucket.window == "5h" then
		return "5h"
	elseif bucket.window == "weekly" then
		return "7d"
	elseif type(bucket.window) == "string" and bucket.window ~= "" then
		return bucket.window
	elseif type(bucket.name) == "string" then
		return bucket.name
	end
	return ""
end

local function format_bucket_inline(bucket: { [string]: any }): string?
	local rem = bucket.remainingPct
	if type(rem) ~= "number" or rem ~= rem then
		return nil
	end
	local win = bucket_short_window(bucket)
	local pct = tostring(math.floor(rem + 0.5)) .. "%"
	local text = if win ~= "" then (win .. "  " .. pct) else pct
	local reset = bucket.resetsInCompact
	if type(reset) == "string" and reset ~= "" then
		text = text .. "  " .. reset
	end
	return text
end

local function format_combined_inline(snap: { [string]: any }): string
	local b5h = find_bucket_by_window(snap, "5h")
	local bwk = find_bucket_by_window(snap, "weekly")
	local parts: { string } = {}
	if b5h ~= nil then
		local s = format_bucket_inline(b5h)
		if s ~= nil then
			table.insert(parts, s)
		end
	end
	if bwk ~= nil then
		local s = format_bucket_inline(bwk)
		if s ~= nil then
			table.insert(parts, s)
		end
	end
	if #parts == 0 then
		for _, bucket in active_group_buckets(snap) do
			if type(bucket) == "table" then
				local s = format_bucket_inline(bucket)
				if s ~= nil then
					table.insert(parts, s)
					if #parts >= 2 then
						break
					end
				end
			end
		end
	end
	if #parts > 0 then
		return table.concat(parts, "  |  ")
	end
	if type(snap.summaryText) == "string" and snap.summaryText ~= "" then
		return snap.summaryText
	end
	return "—"
end

local function render_usage_widget(): { [string]: any }
	local zh = is_zh_ui()
	local snap = usage_snapshot
	if snap == nil then
		return {
			text = "—",
			card = build_card_rows(zh),
		}
	end

	local view: { [string]: any } = {
		text = format_combined_inline(snap),
		card = build_card_rows(zh),
	}
	local value = clamp01(snap.primaryRemainingFraction)
	if value ~= nil then
		view.value = value
	end
	local series = extract_series(snap.series)
	if #series > 0 then
		view.series = series
	end
	return view
end

local function render_window_widget(target_window: string): { [string]: any }?
	local zh = is_zh_ui()
	local snap = usage_snapshot
	if snap == nil then
		return {
			text = "—",
			card = build_card_rows(zh),
		}
	end
	local bucket = find_bucket_by_window(snap, target_window)
	if bucket == nil then
		return nil
	end
	local text = format_bucket_inline(bucket)
	if text == nil then
		return nil
	end
	local view: { [string]: any } = {
		text = text,
		card = build_card_rows(zh),
	}
	local value = clamp01(bucket.remainingFraction)
	if value ~= nil then
		view.value = value
	end
	return view
end

local function cancel_next_poll(): ()
	local existing = next_poll_timer
	if existing ~= nil then
		next_poll_timer = nil
		pcall(function()
			existing:cancel()
		end)
	end
end

local poll_usage: (force: boolean) -> ()

local function schedule_next_poll(delay_ms: number): ()
	cancel_next_poll()
	next_poll_timer = tern.timer(delay_ms, function()
		next_poll_timer = nil
		poll_usage(false)
	end)
end

local function extract_error_line(result: any): string
	local stderr = if type(result.stderr) == "string" then result.stderr else ""
	local first_err = stderr:match("[^\r\n]+")
	if first_err ~= nil and first_err ~= "" then
		return first_err
	end
	local stdout = if type(result.stdout) == "string" then result.stdout else ""
	local first_out = stdout:match("[^\r\n]+")
	if first_out ~= nil and first_out ~= "" then
		return first_out
	end
	return "exit code " .. tostring(result.status)
end

poll_usage = function(force: boolean): ()
	if usage_in_flight then
		return
	end
	usage_in_flight = true
	if force then
		tern.chrome.refresh()
	end

	local ok_run, run_err = pcall(function()
		tern.process.run({ "agy-omp", "usage", "--json" }, { timeout_ms = POLL_TIMEOUT_MS }, function(result)
			usage_in_flight = false
			if result.timed_out then
				usage_error = if is_zh_ui() then "查询超时" else "Timed out"
			elseif type(result.stdout) == "string" and result.stdout ~= "" then
				local ok_dec, decoded = pcall(tern.json.decode, result.stdout)
				if ok_dec and type(decoded) == "table" then
					local d = decoded :: { [string]: any }
					if type(d.groups) == "table" or type(d.today) == "table" then
						usage_snapshot = d
						usage_error = nil
						local ok_t, secs = pcall(os.time)
						if ok_t and type(secs) == "number" then
							usage_updated_at = secs
						end
					else
						usage_error = extract_error_line(result)
					end
				else
					usage_error = extract_error_line(result)
				end
			else
				usage_error = extract_error_line(result)
			end
			tern.chrome.refresh()
			schedule_next_poll(POLL_INTERVAL_MS)
		end)
	end)

	if not ok_run then
		usage_in_flight = false
		usage_error = tostring(run_err)
		tern.chrome.refresh()
		schedule_next_poll(POLL_INTERVAL_MS)
	end
end

tern.chrome.widget("usage", {
	name = "Antigravity Usage",
	description = "Antigravity 5h and 7d quota with local usage card",
	icon = "sparkle",
	styles = { "bar", "ring", "graph", "text" },
	render = render_usage_widget,
})

tern.chrome.widget("usage-5h", {
	name = "Antigravity Usage (5h)",
	description = "Antigravity 5-hour quota bar matching native style",
	icon = "sparkle",
	styles = { "bar", "ring", "text" },
	render = function()
		return render_window_widget("5h")
	end,
})

tern.chrome.widget("usage-weekly", {
	name = "Antigravity Usage (7d)",
	description = "Antigravity weekly quota bar matching native style",
	icon = "sparkle",
	styles = { "bar", "ring", "text" },
	render = function()
		return render_window_widget("weekly")
	end,
})

tern.on("widget_action", function(ev: any, _cx: any): boolean
	if type(ev) == "table" and ev.act == "refresh" and (ev.widget == "usage" or ev.widget == "usage-5h" or ev.widget == "usage-weekly") then
		poll_usage(true)
		return true
	end
	return false
end)

tern.on("locale", function(ev: LocaleEvent): ()
	local trimmed = if type(ev.locale) == "string" then (ev.locale:match("^%s*(.-)%s*$") or ev.locale) else ""
	if trimmed == "" then
		return
	end
	local ok_kv, existing_kv = pcall(tern.kv.get, KV_TERN_UI_LOCALE)
	if not ok_kv or type(existing_kv) ~= "table" or (existing_kv :: { [string]: any }).locale ~= trimmed then
		pcall(tern.kv.set, KV_TERN_UI_LOCALE, {
			locale = trimmed,
			updatedAt = now_unix_ms(),
		})
	end
	write_tern_locale_file(trimmed)
	tern.chrome.refresh()
end)

tern.on("spawn", function(spec: SpawnSpec): SpawnSpec?
	if inject_host_locale_env(spec) then
		return spec
	end
	return nil
end)

schedule_next_poll(INITIAL_POLL_DELAY_MS)
