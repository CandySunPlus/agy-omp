--!strict
-- Host daemon plugin half for `agy-omp`: mirrors Tern's UI locale into
-- spawned panes (`AGY_OMP_HOST_LOCALE`) and `${XDG_STATE_HOME:-~/.local/state}/agy-omp/tern-locale.json`.
-- Session recovery across daemon restarts and hibernation is handled natively by
-- Tern's OSC 7577 Program Resume Protocol emitted directly by `agy-omp`.

local KV_TERN_UI_LOCALE = "tern_ui_locale"
local MAX_LOCALE_BYTES = 4096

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
end)

tern.on("spawn", function(spec: SpawnSpec): SpawnSpec?
	if inject_host_locale_env(spec) then
		return spec
	end
	return nil
end)
