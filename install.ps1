# Put the Hypha host on this Windows machine from a release: one file, which needs no Bun and no checkout.
#   irm https://raw.githubusercontent.com/goondocks-co/hypha/main/install.ps1 | iex
# It checks what a host needs, downloads the release's file for this machine, checks it against the release's
# checksums, and makes it the command `hypha-host`. It writes that one file (in $env:HYPHA_BIN, or ~\.local\bin)
# and nothing else. It needs no administrator. Running it again installs the newest release over the one there.
#   $env:HYPHA_VERSION   a release by its version (0.2.0-beta.1), for a beta or an older one; default: the newest release
#   $env:HYPHA_BIN       the folder the command goes in; default: ~\.local\bin
# Windows 11 x64 and Arm64. Run in a regular PowerShell window with Git for Windows installed.
# Default channel: stable. HYPHA_VERSION selects one download. To follow betas after installation,
# run hypha-host update --channel beta. For setup and host permissions see https://hypha.build/#windows.
# macOS and Linux: install.sh.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # the progress bar makes a download many times slower in Windows PowerShell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# In a function, so that a failure ends this script and not the window it was pasted into.
function Install-HyphaHost {
  $repo = "goondocks-co/hypha"
  $bin = if ($env:HYPHA_BIN) { $env:HYPHA_BIN } else { Join-Path $env:USERPROFILE ".local\bin" }

  # The machine's own processor, not that of the program this runs in: a Windows on Arm machine also runs x64 programs.
  $machine = try { [string][Runtime.InteropServices.RuntimeInformation]::OSArchitecture } catch { "" }
  if (-not $machine) { $machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE } }
  $arch = switch -Regex ($machine) {
    "^(Arm64|ARM64)$" { "arm64"; break }
    "^(X64|AMD64)$" { "x64"; break }
    default { $null }
  }
  if (-not $arch) { Write-Host "No release of Hypha's host is built for a $machine processor."; return }

  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "Missing: git, which every task works in"
    Write-Host "    Install Git for Windows (winget install --id Git.Git -e), open a new window, then run this again."
    return
  }

  $asset = "hypha-host-windows-$arch.exe"
  $base = if ($env:HYPHA_VERSION) { "https://github.com/$repo/releases/download/v$($env:HYPHA_VERSION.TrimStart('v'))" } else { "https://github.com/$repo/releases/latest/download" }
  if ($env:HYPHA_DOWNLOAD_BASE) { $base = $env:HYPHA_DOWNLOAD_BASE }   # for trying this script against files served somewhere else

  # The command is replaced whole or not at all: downloaded beside the old one, checked, then moved over it.
  New-Item -ItemType Directory -Force -Path $bin | Out-Null
  $tmp = Join-Path $bin (".hypha-host." + [guid]::NewGuid().ToString("N").Substring(0, 8))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    Write-Host "Downloading $asset from $base"
    try {
      Invoke-WebRequest "$base/$asset" -OutFile "$tmp\$asset" -UseBasicParsing
      Invoke-WebRequest "$base/SHA256SUMS" -OutFile "$tmp\SHA256SUMS" -UseBasicParsing
    } catch {
      Write-Host "Could not download $asset and its checksums from $base. Nothing was installed."
      return
    }
    $want = (Get-Content "$tmp\SHA256SUMS" | Where-Object { $_ -match " $([regex]::Escape($asset))$" }) -replace " .*", ""
    $got = (Get-FileHash "$tmp\$asset" -Algorithm SHA256).Hash.ToLower()
    if (-not $want -or $want -ne $got) {
      Write-Host "$asset is not the file the release lists in its checksums. Nothing was installed."
      return
    }
    $version = & "$tmp\$asset" --version
    if ($LASTEXITCODE -ne 0 -or -not $version) {
      Write-Host "The downloaded host does not run on this machine. Nothing was installed."
      return
    }
    # Windows will not replace a program that is running, and a host may be. It lets it be renamed, so the old
    # one is moved aside first; the host removes it the next time it starts.
    $target = Join-Path $bin "hypha-host.exe"
    $aside = Test-Path $target
    if ($aside) {
      Remove-Item -Force "$target.old" -ErrorAction SilentlyContinue
      Move-Item -Force $target "$target.old" -ErrorAction Stop
    }
    # The file has just been run, and for a moment afterwards something may still have it open (a virus
    # scanner reads a program the first time it runs). A file that is open cannot be moved, so this waits.
    $moved = $false
    for ($n = 0; $n -lt 40 -and -not $moved; $n++) {
      try { Move-Item -Force "$tmp\$asset" $target -ErrorAction Stop; $moved = $true } catch { Start-Sleep -Milliseconds 250 }
    }
    if (-not $moved) {
      if ($aside) { Move-Item -Force "$target.old" $target -ErrorAction SilentlyContinue }
      Write-Host "Windows would not let the downloaded file be moved into place: something else has it open. Nothing was installed. Try again in a moment."
      return
    }
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }

  # A program, or the script npm installs for one (codex.cmd), which a host starts as the Node program it is.
  $harness = @("claude", "codex") | Where-Object { Get-Command $_ -CommandType Application -ErrorAction SilentlyContinue }
  if (-not $harness) { Write-Host "Note: neither Claude Code nor Codex was found on your PATH. A host needs one of them, signed in, to lead a task." }
  $cmd = "hypha-host"
  if (($env:PATH -split ";" | ForEach-Object { $_.TrimEnd("\") }) -notcontains $bin.TrimEnd("\")) {
    $cmd = "& `"$target`""
    Write-Host "Note: $bin is not on your PATH. Add it, or call the file by its full name as below."
  }
  Write-Host @"
hypha-host $version is installed.

    $cmd link HUB_URL    replace HUB_URL with your hub address, then enter the printed command in Slack
    $cmd install         start the host now and at Windows sign-in through Task Scheduler

Open the settings page it prints, turn on Take work, add your project folders and click Save. If a host was already running here, it is still
the earlier one until ``$cmd install`` restarts it; that interrupts a task running at that moment. Later
releases: $cmd update, then $cmd install. To opt into betas, use $cmd update --channel beta.

Windows has no sandbox Hypha can use, so a host here does not confine tasks: a lead runs as you, with what you
can reach, and the host takes only your own work.
"@
}
Install-HyphaHost
