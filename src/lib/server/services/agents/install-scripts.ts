/**
 * The one-line installers (SPEC-ENROLMENT 4 and 6.2). Each downloads the agent
 * from this server, checks its SHA-256 and runs `bmuster-agent install`. In
 * local network mode (SPEC-INSTALL-OPTIONS L5, L6) the command passes the
 * certificate pin: every download in the script then accepts only the
 * server's own key, and the agent is told to trust only that key.
 */

/** The server's origin goes into a shell script, so it must be plain. */
function checkedOrigin(origin: string): string {
	if (!/^https?:\/\/[A-Za-z0-9.\-:[\]]+$/.test(origin)) {
		throw new Error(`Refusing to put an unusual origin into an install script: ${origin}`);
	}
	return origin;
}

export function linuxInstallScript(origin: string): string {
	return `#!/bin/sh
# BMuster Agent installer for Linux (systemd).
# Usage: curl -fsSL ${checkedOrigin(origin)}/install.sh | sudo sh -s -- --code XXX-XXX-XXX [--name NAME] [--pin-cert sha256:...]
set -eu

URL='${checkedOrigin(origin)}'
CODE=''
NAME=''
PIN=''
while [ $# -gt 0 ]; do
	case "$1" in
		--code) CODE="$2"; shift 2 ;;
		--name) NAME="$2"; shift 2 ;;
		--url) URL="$2"; shift 2 ;;
		--pin-cert) PIN="$2"; shift 2 ;;
		*) echo "Unknown option: $1" >&2; exit 2 ;;
	esac
done

fail() { echo "BMuster: $1" >&2; exit 1; }
[ -n "$CODE" ] || fail "missing --code (make one under Add machine in the console)"
if [ -n "$PIN" ]; then
	printf '%s' "$PIN" | grep -Eq '^sha256:[A-Za-z0-9+/]{43}=$' || fail "--pin-cert must look like sha256: and 44 base64 characters"
fi

# Local network mode: --pinnedpubkey accepts only the server's own key; -k
# only skips the certificate authority check a self-signed certificate
# cannot pass. Any other key is still refused.
fetch() {
	if [ -n "$PIN" ]; then
		curl -fsSL --pinnedpubkey "sha256//\${PIN#sha256:}" -k "$@"
	else
		curl -fsSL "$@"
	fi
}
[ "$(id -u)" -eq 0 ] || fail "run as root, e.g. with sudo"
command -v systemctl >/dev/null 2>&1 || fail "systemd is required"
command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is required"

case "$(uname -m)" in
	x86_64 | amd64) TARGET=x86_64-unknown-linux-gnu ;;
	aarch64 | arm64) TARGET=aarch64-unknown-linux-gnu ;;
	*) fail "unsupported processor: $(uname -m)" ;;
esac

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

MANIFEST=$(fetch "$URL/agent/v1/releases/latest?target=$TARGET") || fail "could not get the agent build for $TARGET from $URL (see the error above). Nothing was installed"
SHA=$(printf '%s' "$MANIFEST" | sed -n 's/.*"sha256":"\\([0-9a-f]\\{64\\}\\)".*/\\1/p')
BIN_URL=$(printf '%s' "$MANIFEST" | sed -n 's/.*"url":"\\([^"]*\\)".*/\\1/p')
VERSION=$(printf '%s' "$MANIFEST" | sed -n 's/.*"version":"\\([^"]*\\)".*/\\1/p')
[ -n "$SHA" ] && [ -n "$BIN_URL" ] || fail "the release manifest is not readable"

echo "BMuster: downloading agent $VERSION for $TARGET"
fetch "$BIN_URL" -o "$TMP/bmuster-agent" || fail "the download from $BIN_URL failed (see the error above). Nothing was installed"
echo "$SHA  $TMP/bmuster-agent" | sha256sum -c - >/dev/null 2>&1 || fail "the download does not match its SHA-256; not installing"
echo "BMuster: the download is complete and matches its SHA-256. Installing."
chmod 0755 "$TMP/bmuster-agent"

set -- install --url "$URL" --code "$CODE"
if [ -n "$NAME" ]; then
	set -- "$@" --name "$NAME"
fi
if [ -n "$PIN" ]; then
	set -- "$@" --pin-cert "$PIN"
fi
"$TMP/bmuster-agent" "$@"
`;
}

export function windowsInstallScript(origin: string): string {
	return `# BMuster Agent installer for Windows. Run in Windows PowerShell as administrator:
# & ([scriptblock]::Create((irm ${checkedOrigin(origin)}/install.ps1))) -Code XXX-XXX-XXX [-Name NAME] [-PinCert sha256:...]
param(
	[Parameter(Mandatory = $true)][string]$Code,
	[string]$Name = '',
	[string]$Url = '${checkedOrigin(origin)}',
	[string]$PinCert = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
	throw 'BMuster: this window is not running as administrator. Close it, right-click Command Prompt or PowerShell, choose Run as administrator, and run the command again. Nothing was installed.'
}

# Before anything is downloaded: the agent cannot start on an older Windows, and says nothing there.
$windows = [Environment]::OSVersion.Version
if ($windows.Build -lt 14393 -or -not [Environment]::Is64BitOperatingSystem) {
	$bits = if ([Environment]::Is64BitOperatingSystem) { '64-bit' } else { '32-bit' }
	throw "BMuster needs 64-bit Windows 10 version 1607 or Windows Server 2016, or later. This computer has $bits Windows $windows. Nothing was installed."
}

# Older Windows PowerShell offers only SSL 3 and TLS 1.0, which the server refuses. This adds
# TLS 1.2; where Windows chooses the versions itself (the value is 0) it changes nothing.
if ([Net.ServicePointManager]::SecurityProtocol) {
	[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
}

# Local network mode: accept only a server certificate whose public key
# (SubjectPublicKeyInfo) has this SHA-256, for this script's downloads only.
$previousCheck = [Net.ServicePointManager]::ServerCertificateValidationCallback
if ($PinCert -ne '') {
	if ($PinCert -cnotmatch '^sha256:[A-Za-z0-9+/]{43}=$') {
		throw 'BMuster: -PinCert must look like sha256: and 44 base64 characters.'
	}
	if ($PSVersionTable.PSEdition -eq 'Core') {
		throw 'BMuster: in local network mode, run this in Windows PowerShell (powershell.exe), which can check the certificate pin.'
	}
	$expectedPin = $PinCert
	[Net.ServicePointManager]::ServerCertificateValidationCallback = {
		param($requestSender, $certificate, $chain, $sslErrors)
		if ($null -eq $certificate) { return $false }
		$der = $certificate.GetRawCertData()
		# One DER header at $at: @(header size, content length).
		$header = {
			param([int]$at)
			$length = [int]$der[$at + 1]
			$size = 2
			if ($length -ge 0x80) {
				$count = $length -band 0x7F
				$length = 0
				for ($k = 0; $k -lt $count; $k++) { $length = $length * 256 + [int]$der[$at + 2 + $k] }
				$size = 2 + $count
			}
			, @($size, $length)
		}
		# Certificate, then TBSCertificate; skip the version, serial, signature,
		# issuer, validity and subject; what follows is subjectPublicKeyInfo.
		$at = (& $header 0)[0]
		$at = $at + (& $header $at)[0]
		if ($der[$at] -eq 0xA0) { $h = & $header $at; $at = $at + $h[0] + $h[1] }
		for ($n = 0; $n -lt 5; $n++) { $h = & $header $at; $at = $at + $h[0] + $h[1] }
		$h = & $header $at
		$spki = New-Object byte[] ($h[0] + $h[1])
		[Array]::Copy($der, $at, $spki, 0, $spki.Length)
		$hash = [Security.Cryptography.SHA256]::Create().ComputeHash($spki)
		('sha256:' + [Convert]::ToBase64String($hash)) -ceq $expectedPin
	}.GetNewClosure()
}

$target = 'x86_64-pc-windows-msvc'
$download = Join-Path $env:TEMP ("bmuster-agent-" + [guid]::NewGuid() + ".exe")
$blocked = 'BMuster: Windows would not let the downloaded agent be read or run, so nothing was installed. This is usually Microsoft Defender or another antivirus: open Windows Security > Virus & threat protection > Protection history to see what it detected. More: https://bmuster.com/code-signing-policy'
try {
	Write-Host "BMuster: asking $Url for the newest agent"
	try {
		$manifest = Invoke-RestMethod "$Url/agent/v1/releases/latest?target=$target"
	} catch {
		throw "BMuster: could not get the agent's details from $Url. $($_.Exception.Message) Nothing was installed."
	}
	Write-Host "BMuster: downloading agent $($manifest.version) for $target"
	try {
		Invoke-WebRequest $manifest.url -OutFile $download -UseBasicParsing
	} catch {
		throw "BMuster: the download from $($manifest.url) failed. $($_.Exception.Message) Nothing was installed."
	}
	# Get-FileHash is a module function in Windows PowerShell 5.1, so it
	# ignores this script's ErrorActionPreference: stop it explicitly. An
	# antivirus that quarantines the download fails here, when it is read.
	try {
		$hash = (Get-FileHash -LiteralPath $download -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
	} catch {
		throw "$blocked Windows said: $($_.Exception.Message)"
	}
	if ($hash -ne $manifest.sha256) { throw 'BMuster: the download does not match its SHA-256; not installing.' }
	Write-Host 'BMuster: the download is complete and matches its SHA-256. Installing.'
	$arguments = @('install', '--url', $Url, '--code', $Code)
	if ($Name -ne '') { $arguments += @('--name', $Name) }
	if ($PinCert -ne '') { $arguments += @('--pin-cert', $PinCert) }
	try {
		& $download @arguments
	} catch {
		throw "$blocked Windows said: $($_.Exception.Message)"
	}
	# Windows ends a program it cannot start with one of these codes, and the program says nothing.
	switch ($LASTEXITCODE) {
		0 { }
		-1073741511 { throw "BMuster: Windows $windows is missing a function the agent needs, so it did not start. Install the newest Windows updates and try again. Nothing was installed." }
		-1073741515 { throw 'BMuster: Windows could not find a DLL the agent needs, so it did not start. Nothing was installed.' }
		default { throw "BMuster: the install did not finish (exit code $LASTEXITCODE). The reason is above." }
	}
} finally {
	[Net.ServicePointManager]::ServerCertificateValidationCallback = $previousCheck
	Remove-Item $download -Force -ErrorAction SilentlyContinue
}
`;
}
