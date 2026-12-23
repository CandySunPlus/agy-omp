param(
    [string]$Version = $(if ($env:AGY_OMP_VERSION) { $env:AGY_OMP_VERSION } else { "latest" }),
    [string]$BinDir = $env:AGY_OMP_BIN_DIR,
    [string]$InstallDir = $env:AGY_OMP_INSTALL_DIR,
    [string]$Repo = $(if ($env:AGY_OMP_REPO) { $env:AGY_OMP_REPO } else { "CandySunPlus/agy-omp" }),
    [string]$Archive = $(if ($env:AGY_OMP_ARCHIVE) { $env:AGY_OMP_ARCHIVE } else { "" }),
    [string]$TernPluginDir = $(if ($env:AGY_OMP_TERN_PLUGIN_DIR) { $env:AGY_OMP_TERN_PLUGIN_DIR } else { "" }),
    [switch]$NoPlugin = ($env:AGY_OMP_NO_PLUGIN -eq "1"),
    [switch]$PluginOnly = ($env:AGY_OMP_PLUGIN_ONLY -eq "1"),
    [switch]$SkipBunCheck = ($env:AGY_OMP_SKIP_BUN_CHECK -eq "1"),
    [switch]$NoModifyPath = ($env:AGY_OMP_NO_MODIFY_PATH -eq "1"),
    [switch]$Uninstall = ($env:AGY_OMP_UNINSTALL -eq "1")
)

$ErrorActionPreference = "Stop"

function Invoke-AgyOmpInstaller {
    param(
        [string]$Version,
        [string]$BinDir,
        [string]$InstallDir,
        [string]$Repo,
        [string]$Archive,
        [string]$TernPluginDir,
        [bool]$NoPlugin,
        [bool]$PluginOnly,
        [bool]$SkipBunCheck,
        [bool]$NoModifyPath,
        [bool]$Uninstall
    )

    function Resolve-DefaultPaths {
        $localData = $env:LOCALAPPDATA
        if (-not $localData -and $env:USERPROFILE) {
            $localData = Join-Path $env:USERPROFILE "AppData\Local"
        }
        if (-not $localData) {
            $localData = Join-Path $HOME ".local\share"
        }
        $resolvedInstall = if ($InstallDir) { $InstallDir } else { Join-Path $localData "agy-omp" }
        $resolvedInstall = $resolvedInstall.TrimEnd("\", "/")
        $resolvedBin = if ($BinDir) { $BinDir } else { Join-Path $resolvedInstall "bin" }
        $resolvedBin = $resolvedBin.TrimEnd("\", "/")
        return @{
            InstallDir = $resolvedInstall
            BinDir = $resolvedBin
        }
    }

    function Find-BunBinary {
        if ($env:AGY_OMP_BUN_BIN -and (Test-Path -LiteralPath $env:AGY_OMP_BUN_BIN)) {
            return $env:AGY_OMP_BUN_BIN
        }
        $cmd = Get-Command bun -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source) {
            return $cmd.Source
        }
        if ($env:BUN_INSTALL) {
            $candidate = Join-Path $env:BUN_INSTALL "bin\bun.exe"
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
        if ($env:USERPROFILE) {
            $candidate = Join-Path $env:USERPROFILE ".bun\bin\bun.exe"
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
        return $null
    }

    function Find-TernBinary {
        if ($env:AGY_OMP_TERN_BIN -and (Test-Path -LiteralPath $env:AGY_OMP_TERN_BIN)) {
            return $env:AGY_OMP_TERN_BIN
        }
        $cmd = Get-Command tern -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source) {
            return $cmd.Source
        }
        $candidates = @()
        if ($env:LOCALAPPDATA) {
            $candidates += (Join-Path $env:LOCALAPPDATA "Programs\Tern\tern.exe")
            $candidates += (Join-Path $env:LOCALAPPDATA "Tern\tern.exe")
        }
        if ($env:USERPROFILE) {
            $candidates += (Join-Path $env:USERPROFILE ".local\bin\tern.exe")
        }
        foreach ($candidate in $candidates) {
            if ($candidate -and (Test-Path -LiteralPath $candidate)) {
                return $candidate
            }
        }
        return $null
    }

    function Resolve-LatestTag {
        param([string]$TargetRepo)

        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $latestUrl = "https://github.com/$TargetRepo/releases/latest"

        try {
            $req = [System.Net.HttpWebRequest]::Create($latestUrl)
            $req.AllowAutoRedirect = $false
            $req.UserAgent = "agy-omp-installer"
            $resp = $req.GetResponse()
            try {
                $loc = $resp.Headers["Location"]
                if ($loc -and $loc -match "/releases/tag/([^/?#]+)") {
                    return $Matches[1]
                }
            } finally {
                $resp.Close()
            }
        } catch [System.Net.WebException] {
            if ($_.Exception.Response) {
                try {
                    $loc = $_.Exception.Response.Headers["Location"]
                    if ($loc -and $loc -match "/releases/tag/([^/?#]+)") {
                        return $Matches[1]
                    }
                } finally {
                    $_.Exception.Response.Close()
                }
            }
        } catch {
            # Fallback to GitHub Releases API below
        }

        try {
            $apiUrl = "https://api.github.com/repos/$TargetRepo/releases/latest"
            $release = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "agy-omp-installer" }
            if ($release -and $release.tag_name) {
                return [string]$release.tag_name
            }
        } catch {
            # Handled by final throw below
        }

        throw "Could not resolve latest release tag for https://github.com/$TargetRepo/releases/latest. Ensure a release is published or pass -Version vX.Y.Z."
    }

    function Verify-Sha256 {
        param(
            [string]$FilePath,
            [string]$FileName,
            [string]$SumsPath
        )

        $expected = $null
        foreach ($line in (Get-Content -LiteralPath $SumsPath)) {
            $trimmed = $line.Trim()
            if (-not $trimmed) { continue }
            $parts = $trimmed -split "\s+", 2
            if ($parts.Length -eq 2) {
                $candidateName = $parts[1].TrimStart("*")
                if ($candidateName -eq $FileName) {
                    $expected = $parts[0].ToLowerInvariant()
                    break
                }
            }
        }

        if (-not $expected) {
            throw "Checksum entry for $FileName was not found in SHA256SUMS.txt."
        }

        $actual = (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $expected) {
            throw "SHA-256 mismatch for $FileName. Expected $expected but got $actual."
        }
    }

    function Copy-PluginFiles {
        param(
            [string]$SourceDir,
            [string]$DestDir
        )

        if (Test-Path -LiteralPath $DestDir) {
            Remove-Item -LiteralPath $DestDir -Recurse -Force
        }
        New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
        foreach ($file in @("plugin.toml", "host.luau", "window.luau", "widget.css")) {
            Copy-Item -LiteralPath (Join-Path $SourceDir $file) -Destination (Join-Path $DestDir $file) -Force
        }
    }

    function Write-Shims {
        param(
            [string]$TargetBinDir,
            [string]$TargetAppDir,
            [string]$Name,
            [string]$EntryFile
        )

        $entryPath = Join-Path $TargetAppDir $EntryFile
        $cmdPath = Join-Path $TargetBinDir "$Name.cmd"
        $ps1Path = Join-Path $TargetBinDir "$Name.ps1"

        $cmdLines = @(
            "@echo off",
            "setlocal EnableExtensions",
            "set ""AGY_OMP_ENTRY=$entryPath""",
            "set ""BUN_BIN=""",
            "if defined AGY_OMP_BUN_BIN if exist ""%AGY_OMP_BUN_BIN%"" set ""BUN_BIN=%AGY_OMP_BUN_BIN%""",
            "if not defined BUN_BIN (",
            "  for /f ""delims="" %%I in ('where bun 2^>nul') do (",
            "    if not defined BUN_BIN set ""BUN_BIN=%%I""",
            "  )",
            ")",
            "if not defined BUN_BIN if defined BUN_INSTALL if exist ""%BUN_INSTALL%\bin\bun.exe"" set ""BUN_BIN=%BUN_INSTALL%\bin\bun.exe""",
            "if not defined BUN_BIN if exist ""%USERPROFILE%\.bun\bin\bun.exe"" set ""BUN_BIN=%USERPROFILE%\.bun\bin\bun.exe""",
            "if not defined BUN_BIN (",
            "  echo Error: Bun runtime is required to run agy-omp.>&2",
            "  echo Install Bun with:>&2",
            "  echo   powershell -c ""irm bun.sh/install.ps1 | iex"">&2",
            "  exit /b 1",
            ")",
            """%BUN_BIN%"" ""%AGY_OMP_ENTRY%"" %*",
            "exit /b %ERRORLEVEL%"
        )
        [System.IO.File]::WriteAllText($cmdPath, ($cmdLines -join "`r`n") + "`r`n", [System.Text.Encoding]::ASCII)

        $escapedEntry = $entryPath.Replace("'", "''")
        $ps1Lines = @(
            "`$ErrorActionPreference = 'Stop'",
            "`$Entry = '$escapedEntry'",
            "function Resolve-BunBinary {",
            "    if (`$env:AGY_OMP_BUN_BIN -and (Test-Path -LiteralPath `$env:AGY_OMP_BUN_BIN)) { return `$env:AGY_OMP_BUN_BIN }",
            "    `$cmd = Get-Command bun -ErrorAction SilentlyContinue",
            "    if (`$cmd -and `$cmd.Source) { return `$cmd.Source }",
            "    if (`$env:BUN_INSTALL) {",
            "        `$candidate = Join-Path `$env:BUN_INSTALL 'bin\bun.exe'",
            "        if (Test-Path -LiteralPath `$candidate) { return `$candidate }",
            "    }",
            "    if (`$env:USERPROFILE) {",
            "        `$candidate = Join-Path `$env:USERPROFILE '.bun\bin\bun.exe'",
            "        if (Test-Path -LiteralPath `$candidate) { return `$candidate }",
            "    }",
            "    return `$null",
            "}",
            "`$bunBin = Resolve-BunBinary",
            "if (-not `$bunBin) {",
            "    [Console]::Error.WriteLine('Error: Bun runtime is required to run agy-omp.')",
            "    [Console]::Error.WriteLine('Install Bun with:')",
            "    [Console]::Error.WriteLine('  powershell -c ""irm bun.sh/install.ps1 | iex""')",
            "    exit 1",
            "}",
            "& `$bunBin `$Entry @args",
            "exit `$LASTEXITCODE"
        )
        [System.IO.File]::WriteAllText($ps1Path, ($ps1Lines -join "`r`n") + "`r`n", [System.Text.Encoding]::ASCII)
    }

    function Add-ToUserPath {
        param([string]$TargetBinDir)

        $normalizedTarget = $TargetBinDir.TrimEnd("\", "/")
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $entries = @()
        if ($userPath) {
            $entries = $userPath -split ";" | Where-Object { $_ -and $_.Trim() -ne "" }
        }

        $alreadyInUser = $false
        foreach ($item in $entries) {
            if ($item.Trim().TrimEnd("\", "/").ToLowerInvariant() -eq $normalizedTarget.ToLowerInvariant()) {
                $alreadyInUser = $true
                break
            }
        }

        if (-not $alreadyInUser) {
            $newEntries = @($entries) + @($TargetBinDir)
            [Environment]::SetEnvironmentVariable("Path", ($newEntries -join ";"), "User")
            Write-Host "Added $TargetBinDir to user PATH (open a new shell to pick it up everywhere)."
        }

        $sessionEntries = @()
        if ($env:Path) {
            $sessionEntries = $env:Path -split ";" | Where-Object { $_ -and $_.Trim() -ne "" }
        }
        $alreadyInSession = $false
        foreach ($item in $sessionEntries) {
            if ($item.Trim().TrimEnd("\", "/").ToLowerInvariant() -eq $normalizedTarget.ToLowerInvariant()) {
                $alreadyInSession = $true
                break
            }
        }
        if (-not $alreadyInSession) {
            $env:Path = ($TargetBinDir + ";" + $env:Path).TrimEnd(";")
        }
    }

    function Remove-FromUserPath {
        param([string]$TargetBinDir)

        $normalizedTarget = $TargetBinDir.TrimEnd("\", "/").ToLowerInvariant()
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        if (-not $userPath) { return }
        $filtered = @()
        $changed = $false
        foreach ($item in ($userPath -split ";")) {
            if (-not $item -or $item.Trim() -eq "") { continue }
            if ($item.Trim().TrimEnd("\", "/").ToLowerInvariant() -eq $normalizedTarget) {
                $changed = $true
            } else {
                $filtered += $item
            }
        }
        if ($changed) {
            [Environment]::SetEnvironmentVariable("Path", ($filtered -join ";"), "User")
            Write-Host "Removed $TargetBinDir from user PATH."
        }
    }

    function Install-TernPlugin {
        param(
            [string]$PluginSource,
            [string]$ExplicitDir
        )

        if ($ExplicitDir) {
            $dest = Join-Path $ExplicitDir "agy-omp"
            Copy-PluginFiles -SourceDir $PluginSource -DestDir $dest
            Write-Host "Installed Tern plugin to $dest"
            return
        }

        $ternBin = Find-TernBinary
        if ($ternBin) {
            $installed = $false
            try {
                & $ternBin plugin install $PluginSource --force *> $null
                if ($LASTEXITCODE -eq 0) { $installed = $true }
            } catch { }

            if (-not $installed) {
                try {
                    & $ternBin plugin install $PluginSource *> $null
                    if ($LASTEXITCODE -eq 0) { $installed = $true }
                } catch { }
            }

            if ($installed) {
                try { & $ternBin plugin reload *> $null } catch { }
                Write-Host "Installed Tern plugin via $ternBin plugin install"
                return
            }

            try {
                $ternDir = (& $ternBin plugin dir 2>$null | Select-Object -First 1)
                if ($ternDir) {
                    $ternDir = ([string]$ternDir).Trim()
                    if ($ternDir) {
                        $dest = Join-Path $ternDir "agy-omp"
                        Copy-PluginFiles -SourceDir $PluginSource -DestDir $dest
                        try { & $ternBin plugin reload *> $null } catch { }
                        Write-Host "Installed Tern plugin to $dest"
                        return
                    }
                }
            } catch { }

            Write-Warning "Found tern at $ternBin, but automatic plugin installation failed."
            Write-Host "Install manually with: `"$ternBin`" plugin install `"$PluginSource`" --force"
            return
        }

        $fallbackRoot = $null
        if ($env:APPDATA) {
            $ternDataDir = Join-Path $env:APPDATA "Tern"
            if (Test-Path -LiteralPath $ternDataDir) {
                $fallbackRoot = Join-Path $ternDataDir "plugins\agy-omp"
            }
        }

        if ($fallbackRoot) {
            Copy-PluginFiles -SourceDir $PluginSource -DestDir $fallbackRoot
            Write-Host "Copied Tern plugin to $fallbackRoot"
        } else {
            Write-Warning "Tern CLI (tern) was not found on PATH; plugin files were saved to $PluginSource"
        }
        Write-Host "Once Tern is available, register/reload the plugin with:"
        Write-Host "  tern plugin install `"$PluginSource`" --force"
    }

    function Find-PackageRoot {
        param([string]$ExtractDir)

        if ((Test-Path -LiteralPath (Join-Path $ExtractDir "bin\agy-omp.js")) -and (Test-Path -LiteralPath (Join-Path $ExtractDir "plugin\plugin.toml"))) {
            return $ExtractDir
        }
        foreach ($child in (Get-ChildItem -LiteralPath $ExtractDir -Directory)) {
            if ((Test-Path -LiteralPath (Join-Path $child.FullName "bin\agy-omp.js")) -and (Test-Path -LiteralPath (Join-Path $child.FullName "plugin\plugin.toml"))) {
                return $child.FullName
            }
        }
        return $null
    }

    $paths = Resolve-DefaultPaths
    $InstallDir = $paths.InstallDir
    $BinDir = $paths.BinDir

    if ($Uninstall) {
        foreach ($shim in @("agy-omp.cmd", "agy-omp.ps1", "agy-acp-omp.cmd", "agy-acp-omp.ps1")) {
            $shimPath = Join-Path $BinDir $shim
            if (Test-Path -LiteralPath $shimPath) {
                Remove-Item -LiteralPath $shimPath -Force
            }
        }
        if (Test-Path -LiteralPath $InstallDir) {
            Remove-Item -LiteralPath $InstallDir -Recurse -Force
        }
        if (-not $NoModifyPath -and ($BinDir.ToLowerInvariant() -eq (Join-Path $InstallDir "bin").ToLowerInvariant())) {
            Remove-FromUserPath -TargetBinDir $BinDir
        }
        Write-Host "Removed CLI launchers from $BinDir and installation files from $InstallDir"

        if ($TernPluginDir) {
            $explicitTarget = Join-Path $TernPluginDir "agy-omp"
            if (Test-Path -LiteralPath $explicitTarget) {
                Remove-Item -LiteralPath $explicitTarget -Recurse -Force
                Write-Host "Removed Tern plugin from $explicitTarget"
            }
        } else {
            $ternBin = Find-TernBinary
            if ($ternBin) {
                try { & $ternBin plugin remove agy-omp *> $null } catch { }
                try {
                    $ternDir = (& $ternBin plugin dir 2>$null | Select-Object -First 1)
                    if ($ternDir) {
                        $dest = Join-Path ([string]$ternDir).Trim() "agy-omp"
                        if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
                    }
                } catch { }
                try { & $ternBin plugin reload *> $null } catch { }
                Write-Host "Removed Tern plugin via $ternBin"
            }
            if ($env:APPDATA) {
                $appDataPlugin = Join-Path $env:APPDATA "Tern\plugins\agy-omp"
                if (Test-Path -LiteralPath $appDataPlugin) {
                    Remove-Item -LiteralPath $appDataPlugin -Recurse -Force
                    Write-Host "Removed Tern plugin from $appDataPlugin"
                }
            }
        }
        return
    }

    if ($PluginOnly -and $NoPlugin) {
        throw "Cannot combine -PluginOnly and -NoPlugin."
    }

    $bunBin = Find-BunBinary
    if (-not $PluginOnly -and -not $SkipBunCheck -and -not $bunBin) {
        Write-Host "Error: Bun runtime is required to run agy-omp and agy-acp-omp, but bun was not found." -ForegroundColor Red
        Write-Host ""
        Write-Host "Install Bun first with:"
        Write-Host '  powershell -c "irm bun.sh/install.ps1 | iex"'
        Write-Host ""
        Write-Host "Then re-run this installer (or pass -SkipBunCheck to install files first)."
        throw "Bun runtime is required."
    }

    $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-omp-install-" + [System.Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

    try {
        $archivePath = $Archive
        if ($archivePath) {
            if (-not (Test-Path -LiteralPath $archivePath)) {
                throw "Archive not found: $archivePath"
            }
            Write-Host "Installing agy-omp from local archive: $archivePath"
        } else {
            $tag = $Version
            if ($Version -eq "latest") {
                $tag = Resolve-LatestTag -TargetRepo $Repo
            } elseif (-not $Version.StartsWith("v")) {
                $tag = "v$Version"
            }

            $archiveName = "agy-omp-$tag.zip"
            $baseUrl = "https://github.com/$Repo/releases/download/$tag"
            $archivePath = Join-Path $tmpDir $archiveName
            $sumsPath = Join-Path $tmpDir "SHA256SUMS.txt"

            Write-Host "Downloading agy-omp $tag from $Repo..."
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$archiveName" -OutFile $archivePath
            Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHA256SUMS.txt" -OutFile $sumsPath
            Verify-Sha256 -FilePath $archivePath -FileName $archiveName -SumsPath $sumsPath
        }

        $extractDir = Join-Path $tmpDir "extract"
        New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
        if ($archivePath.ToLowerInvariant().EndsWith(".zip")) {
            Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDir -Force
        } else {
            & tar -xzf $archivePath -C $extractDir
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to extract $archivePath using tar."
            }
        }

        $pkgRoot = Find-PackageRoot -ExtractDir $extractDir
        if (-not $pkgRoot) {
            throw "Release archive does not contain expected agy-omp files (bin\agy-omp.js, plugin\plugin.toml)."
        }

        $proxyBundle = Join-Path $pkgRoot "bin\agy-acp-omp.js"
        $hostLuau = Join-Path $pkgRoot "plugin\host.luau"
        $windowLuau = Join-Path $pkgRoot "plugin\window.luau"
        if (-not (Test-Path -LiteralPath $proxyBundle) -or -not (Test-Path -LiteralPath $hostLuau) -or -not (Test-Path -LiteralPath $windowLuau)) {
            throw "Release archive is incomplete."
        }

        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

        if (-not $PluginOnly) {
            $appDir = Join-Path $InstallDir "app"
            if (Test-Path -LiteralPath $appDir) {
                Remove-Item -LiteralPath $appDir -Recurse -Force
            }
            New-Item -ItemType Directory -Path $appDir -Force | Out-Null
            New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

            Copy-Item -LiteralPath (Join-Path $pkgRoot "bin\agy-omp.js") -Destination (Join-Path $appDir "agy-omp.js") -Force
            Copy-Item -LiteralPath $proxyBundle -Destination (Join-Path $appDir "agy-acp-omp.js") -Force

            foreach ($extraFile in @("manifest.json", "LICENSE", "README.md")) {
                $srcExtra = Join-Path $pkgRoot $extraFile
                if (Test-Path -LiteralPath $srcExtra) {
                    Copy-Item -LiteralPath $srcExtra -Destination (Join-Path $InstallDir $extraFile) -Force
                }
            }

            Write-Shims -TargetBinDir $BinDir -TargetAppDir $appDir -Name "agy-omp" -EntryFile "agy-omp.js"
            Write-Shims -TargetBinDir $BinDir -TargetAppDir $appDir -Name "agy-acp-omp" -EntryFile "agy-acp-omp.js"
            $metaObj = @{
                installDir = $InstallDir
                binDir = $BinDir
                repo = $Repo
                noPlugin = [bool]$NoPlugin
                ternPluginDir = $TernPluginDir
            }
            $metaJson = ($metaObj | ConvertTo-Json -Depth 2) + "`n"
            [System.IO.File]::WriteAllText((Join-Path $InstallDir "install-meta.json"), $metaJson, (New-Object System.Text.UTF8Encoding($false)))
            Write-Host "Installed agy-omp and agy-acp-omp to $BinDir"

            if (-not $NoModifyPath) {
                Add-ToUserPath -TargetBinDir $BinDir
            }
        }

        if (-not $NoPlugin) {
            $installedPluginDir = Join-Path $InstallDir "plugin"
            Copy-PluginFiles -SourceDir (Join-Path $pkgRoot "plugin") -DestDir $installedPluginDir
            Install-TernPlugin -PluginSource $installedPluginDir -ExplicitDir $TernPluginDir
        }

        if (-not $PluginOnly) {
            if ($bunBin) {
                $verOut = & (Join-Path $BinDir "agy-omp.cmd") --version
                if ($LASTEXITCODE -ne 0) {
                    throw "Installed launcher verification failed."
                }
                Write-Host "Verified: $verOut"
            } else {
                Write-Warning "Skipped CLI verification because Bun was not found (-SkipBunCheck)."
                Write-Host 'Install Bun before running agy-omp: powershell -c "irm bun.sh/install.ps1 | iex"'
            }

            $agyCmd = Get-Command agy -ErrorAction SilentlyContinue
            if (-not $agyCmd) {
                Write-Warning "Google Antigravity CLI (agy) was not found on PATH."
                Write-Host "Make sure agy is installed and on PATH before launching agy-omp or agy-acp-omp."
            }
        }

        Write-Host "Done."
    } finally {
        if (Test-Path -LiteralPath $tmpDir) {
            Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Invoke-AgyOmpInstaller `
    -Version $Version `
    -BinDir $BinDir `
    -InstallDir $InstallDir `
    -Repo $Repo `
    -Archive $Archive `
    -TernPluginDir $TernPluginDir `
    -NoPlugin ([bool]$NoPlugin) `
    -PluginOnly ([bool]$PluginOnly) `
    -SkipBunCheck ([bool]$SkipBunCheck) `
    -NoModifyPath ([bool]$NoModifyPath) `
    -Uninstall ([bool]$Uninstall)
