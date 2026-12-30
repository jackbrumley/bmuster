/** Release notes shared by the console and release packaging. */

/**
 * What to try on real machines before trusting a release: the checks the
 * automated tests cannot make (a phone in the hand, a real desktop, SELinux
 * enforcing). Shown on the Updates page and in the GitHub release notes.
 */
type ReleaseTesting = { kind: 'none' } | { kind: 'steps'; steps: readonly [string, ...string[]] };

export type Release = {
	version: string;
	testing: ReleaseTesting;
	changes: readonly [string, ...string[]];
};

export const CHANGELOG = [
	{
		version: '0.9.0',
		testing: {
			kind: 'steps',
			steps: [
				'Update the server, then the agents. Sign in, open a desktop, run a command and send a file',
				'Open one machine in two browsers as two people, on different tabs, and unplug it from the network: every tab shows Reconnecting, then Offline, at the same time, and Online again when it is back',
				'Leave the Machines page open while a colleague renames a machine: the new name shows by itself',
				'Open Settings → Security: read Status and fix what it names. Sign-in providers are there now, not in the menu',
				'From a phone on mobile data, open the console address followed by /wp-login.php three times: the address shows under Address blocking as one it would block',
				'Run cat /etc/shadow on a Linux machine with Risky actions on Watch only: it runs, and admins are told',
				'Set Risky actions to On and run it again: it waits under Approvals until another admin decides',
				'Sign in from a browser you have not used before: you and the admins get an alert',
				'If you have a log server, fill in Log forwarding and press the test button: the message arrives there',
				'On the server, run bmuster-server blocking status: it says the mode and who is blocked'
			]
		},
		changes: [
			'A machine shows the same status everywhere, for everyone: Online now means that a session can start on it. Before, a page could say Online while Terminal said offline',
			'Every open page follows changes by itself, whoever makes them: machines, approvals, share links, sessions, settings and updates',
			'A page left open no longer loses what you typed when the server restarts, and no longer keeps you signed in when nobody uses it',
			'Times and countdowns follow the server’s clock, not the clock of your computer',
			'Settings has a Security tab, with a status at the top that names what needs attention. Sign-in providers moved there from the menu',
			'See who is trying to get in: what was refused in the last 7 days, and from which address',
			'Address blocking stops an address that keeps trying, for longer each time. It is on for new servers; a server you update only watches until you turn it on',
			'Risky actions: a command or file action that an intruder would use, such as reading passwords or turning off protection, waits for another admin. It is on for new servers; a server you update only watches until you turn it on',
			'An account that suddenly runs risky actions is paused until another admin has looked',
			'Alerts for a paused sign-in, a blocked address, a burst of attacks and a sign-in from a new device, each with its own switch',
			'Send the security log to your own log server with standard syslog (RFC 5424), over TLS, TCP or UDP',
			'bmuster-server blocking and resume-account let you back in from the server when an address is blocked or an account is paused',
			'The users export has a Status column (Active, Disabled or Paused) in place of Disabled'
		]
	},
	{
		version: '0.8.0',
		testing: {
			kind: 'steps',
			steps: [
				'Update the server, then the agents. Sign in, open a desktop, run a command and send a file',
				'On the server, run bmuster-server status: it says the address BMuster really serves, http or https',
				'Edit a user and change how they sign in: provider only, and a link to set a password',
				'Turn on Settings → General → Also ask after a sign-in provider, then sign in with Microsoft 365: BMuster asks for a code, or to set one up. Turn it off again if you do not want it',
				'Ask an AI assistant to run one command on more than 10 machines: one approval lists them all, and you type how many',
				'Filter the Machines page by a group, then use Select and the export',
				'Add a user and choose their groups in the same form',
				'Open a sign-in provider and save it with a wrong address: it says why and does not save',
				'In a desktop, type a long text and press Disconnect at the machine: the typing stops at once',
				'Look at a Windows Server 2016 machine: it shows as Windows Server 2016',
				'Type five wrong codes on an agent’s own page: it pauses, and a restart of the agent does not end the pause'
			]
		},
		changes: [
			'One approval can cover up to 100 machines. Above 10, the person approving types how many',
			'An admin can change how someone signs in, from Edit user: with a provider only, or with a link to set a password',
			'A setting asks for a BMuster code after Microsoft 365 or another provider too. It is off until you turn it on',
			'Filter the Machines page by group, and choose groups while adding a user',
			'Saving a sign-in provider checks its address, and turning one off names the people who would lose their only way in',
			'Admins see a notice when the nightly database copy fails, and email counts as ready only after an email was accepted',
			'bmuster-server local-network-mode on or off changes that setting from the server, when a wrong proxy setting keeps you out',
			'bmuster-server status shows the address the server really uses',
			'Each machine shows the address its agent uses, and changing the console address names the machines that may lose contact',
			'Windows Server machines show their own name, such as Windows Server 2016, instead of Windows 10',
			'Security: limits on how much and how often strangers can send, no answer from BMuster itself to the paths that scanners try, and stricter checks on everything that agents and viewers send',
			'Security: Disconnect and End now stop input at once, and a resumed upload never trusts a file that another user made',
			'Security: a password reset or a disabled account also ends sign-ins that wait for their code',
			'Security: wrong codes on an agent’s own page lead to longer and longer pauses, also after a restart',
			'Security: one broken connection can no longer stop the server',
			'Security: the key that signs releases is kept apart from the tools that build them'
		]
	},
	{
		version: '0.7.1',
		testing: {
			kind: 'steps',
			steps: [
				'Install the server on a minimal Debian 13 with the one-line command: it starts, with no extra packages',
				'On an Android phone, more than 12 hours after signing in, open a desktop: the question about who you are shows on top of full screen',
				'Open Add machine and go through each of the three ways: Enrolment code, Command and Deployment tool',
				'On an older Windows, such as Server 2016, paste the command into Command Prompt as administrator: the agent installs. Desktop, files and commands work, and Terminal says which Windows it needs',
				'Run the downloaded agent with a wrong code over an agent that works: it says why it stopped, and the old agent stays online',
				'Make two security changes one after the other: BMuster asks for your code once',
				'Turn local network mode off, or on: it says what to change on your proxy, and every page shows the restart command until you restart',
				'As a member, connect an AI assistant: it lists only machines you can see, and asks to run commands only where you have Run commands',
				'As someone invited who has never signed in, press Continue with Microsoft 365: Microsoft asks who you are, and then BMuster opens',
				'Edit a sign-in provider on a small screen: the title and the buttons stay in view while the settings scroll. Save closes it and says it is saved. Delete is red and asks first',
				'After updating, open Settings → AI assistants and check what assistants may reach. People with AI commands but not Run commands can no longer have an assistant ask'
			]
		},
		changes: [
			'The server installs and starts on minimal Linux systems, and checks that it can run there before it changes anything',
			'Signing in with Microsoft 365, Authentik or another provider works again: it stopped with error 500 before it reached the provider',
			'The question about who you are is no longer hidden behind full screen on phones',
			'Add machine asks how you want to install the agent, then shows only the steps for that way',
			'The Windows command works in Command Prompt and PowerShell, and on older Windows that has TLS 1.2 off',
			'The Windows agent installs on Windows 10 version 1607 and Server 2016. Terminal needs version 1809 or Server 2019',
			'Installers and agent commands say each step, why they stopped and what to do next. A failed reinstall leaves the old agent working',
			'An AI assistant never reaches more than the person it acts for, and one setting chooses what assistants may reach',
			'An authenticator code or password covers further security changes for 10 minutes, and a used code says that it was used',
			'BMuster says what to change on your proxy before you turn local network mode on or off, and shows the restart command until you restart',
			'When an update takes more than five minutes, the page shows how to look at the server',
			'Adding a person who cannot see any machine yet says so',
			'Every pop-up keeps its title and its buttons in view while the content scrolls, and messages such as Saved show over it',
			'Saving a changed sign-in provider closes it and says that it is saved'
		]
	},
	{
		version: '0.7.0',
		testing: {
			kind: 'steps',
			steps: [
				'Update the server and the agents first: a machine on an older agent shows a blurry picture when zoomed until it is updated',
				'On a phone on mobile data, open a large desktop with Quality on High, zoom in on a page of text and pan across it: the text is readable within a second or two of stopping and then sharpens, and going back to where you were is sharp at once',
				'Do the same on Wi-Fi: the zoomed picture is sharp almost straight away',
				'Zoomed in, type in a text editor and scroll a page: the changes show as they happen, and nothing old stays on the screen',
				'Zoomed in, switch to another screen and to All screens, and lock the machine: nothing from the earlier screen stays',
				'Zoom from the middle of a pinch, out to Fit and in again: no seams or tiles in the wrong place',
				'Zoom in on a Windows machine and on a Linux machine, in the tab, in full screen and in a pop-out window',
				'Afterwards, open the Manage tab of the machine: the session shows how long zoomed views took to be readable and sharp'
			]
		},
		changes: [
			'Zoomed in, the picture sharpens much sooner on mobile data: it shows piece by piece from the middle, readable first and then at full quality',
			'Panning a zoomed picture sends only the parts you have not seen, and going back to a part is sharp at once',
			'On a slow connection the picture no longer pauses and starts again over and over',
			'The session list on the Manage tab shows how long zoomed views took to become readable and sharp'
		]
	},
	{
		version: '0.6.1',
		testing: {
			kind: 'steps',
			steps: [
				'On a phone, open a desktop, switch to another app for five minutes and come back: the same session returns within a few seconds. Do it again with aeroplane mode on for a minute',
				'On a machine with several screens, pick one that is not the primary, disconnect and connect again: the session opens on the screen you picked',
				'Sign in on a phone with Keep me signed in on this device ticked, leave it overnight and open BMuster again: it is still signed in',
				'In full screen on a phone in fixed cursor mode, open the menu, drag and pinch the picture and tap a button on the machine: the menu stays open and the cursor sits in the middle of the part still showing. The X closes it',
				'Control a Linux Mint machine from a phone, type in a text editor and switch screens: the cursor never disappears',
				'Update an agent on Windows and one on Linux, connect, and check that the notice sits at the bottom right of the primary screen, above the taskbar, and still opens and disconnects',
				'With a member connected to a desktop, take their access away under Access rules: the session ends within a few seconds',
				'Change your own password on the Users page: it asks for the current one, and your other browsers are signed out',
				'More than 12 hours after signing in, open a terminal, a desktop and files: BMuster asks for your password or code once, then lets you carry on',
				'Add or change a user and an access rule: each asks for your password or code',
				'On Windows, install the agent and the server over the ones already there: both start again, and the machine comes back online',
				'On Linux, run a saved command and a typed one: both give their usual output and exit code',
				'Behind a proxy, sign in as an admin, follow the notice to Settings → Security and trust the proxy: Activity then shows the public address of a phone on mobile data',
				'Connect an AI assistant such as Claude: type a wrong password once, then the right one, and it connects',
				'If you use a sign-in provider, sign in with it, and link one from Account'
			]
		},
		changes: [
			'A desktop session waits 15 minutes for your phone to come back, and reconnects as soon as you return to the page',
			'A new desktop session opens on the screen you last picked on that machine',
			'Keep me signed in on this device lasts 14 days between visits, up to 90 days',
			'Disabling someone, taking their access away, resetting their password or signing them out ends their remote sessions too',
			'The phone menu is shorter, reaches the edges of the screen and leaves the picture usable while it is open; its button becomes an X that closes it',
			'Return and Backspace join the phone keys',
			'The cursor always shows while you control a machine by touch',
			'The connected notice moves to the bottom right of the primary screen, clear of window close buttons',
			'Machines has an Add machine button for admins, and the phone tab bar says Add',
			'The browser tab always says BMuster',
			'Changing your own password asks for the current one and signs out your other browsers',
			'A sign-in provider no longer links to an account in use because the email matches: link it from Account instead. The provider must confirm the email is verified',
			'Opening a terminal, desktop or files asks who you are again when 12 hours have passed since you last proved it',
			'Changing users, access rules, sign-in providers or security settings asks for your password or authenticator code each time',
			'An access rule that asks first now holds back terminals, files and commands too, not only the desktop, until BMuster can ask the person at the screen',
			'BMuster notices when it is behind a proxy and, once an admin confirms it, records the real address of each visitor; the ADDRESS_HEADER and XFF_DEPTH settings are gone',
			'Admins are told, in the app and by email, when an admin is added or a role, two-factor, sign-in provider or security setting changes',
			'Changing or resetting a password also ends the AI access, diagnostics tokens and share links of that person, so assistants need connecting again',
			'Changing the email server or a sign-in provider asks for its password or secret again',
			'Saved commands an AI assistant runs wait for approval unless you have chosen otherwise in settings',
			'Commands run on Linux no longer show in the list of processes',
			'Security fixes in the packages the server and agent are built from'
		]
	},
	{
		version: '0.5.6',
		testing: {
			kind: 'steps',
			steps: [
				'In a full-screen desktop session on a laptop, click Zoom in and leave the panel open. Move the pointer towards the right or left edge and check that the picture pans',
				'While zoomed in with Scale set to Fit, switch from Medium to Extra high and check that the entire cropped picture refreshes',
				'Click outside Picture settings to close it. Disconnect and reconnect, and check that the first picture is fresh'
			]
		},
		changes: [
			'Mouse edge panning works while the Zoom panel is open, including beside letterbox bars',
			'The zoomed picture redraws as a whole when a frame is incomplete, and reconnecting requests a fresh picture',
			'Click outside the desktop controls to close their panels'
		]
	},
	{
		version: '0.5.5',
		testing: {
			kind: 'steps',
			steps: [
				'On a laptop connected to a machine with several displays, open Displays from the toolbar and switch between a monitor and All screens',
				'Zoom into fine text on a large remote display using the trackpad or Zoom button, then move the pointer towards an edge and check that the picture pans',
				'With an updated agent and Picture scale set to Fit, pause after zooming to check that the text sharpens, then drag a window between monitors in All screens'
			]
		},
		changes: [
			'Displays opens from the remote desktop toolbar, with room for monitor names to wrap',
			'Zoom in with the toolbar or a laptop trackpad and move the pointer towards the edge to pan',
			'Updated agents send more detail for the area in view when you zoom in with Fit selected'
		]
	},
	{
		version: '0.5.4',
		testing: {
			kind: 'steps',
			steps: [
				'As an admin, find a machine with "Update available": click the badge on its card, table row, phone list line and machine header; each opens Manage at Agent update, which takes the focus and is outlined for a moment',
				'As someone who may not update agents: the badge is plain text, not a link',
				"On a Windows test machine, use Uninstall on the agent's local page: a few seconds later the service stops and the program folder is removed"
			]
		},
		changes: [
			'The "Update available" badge now takes admins straight to the machine\'s Agent update section',
			"Uninstall from the agent's local page on Windows now starts its clean-up in a hidden console of its own, the way every app's updater does, instead of a detached process that could exit without doing anything"
		]
	},
	{
		version: '0.5.3',
		testing: {
			kind: 'steps',
			steps: [
				'Pop-out window: tap the grip; the white button appears where the grip was; tap it and the grip lands back under it',
				'The figures are stacked and the bar stays narrow; the dot is green on a good connection and turns amber or red when Auto drops quality',
				'Drag the bar near the top centre and let go: it snaps there; hover each icon for its tooltip',
				'Press Ctrl+Alt+Home: the control collapses and expands, and nothing types on the machine',
				'Move the bar on one machine, open another: each keeps its own place; a machine never opened starts where you last left it'
			]
		},
		changes: [
			'Floating desktop control: collapsing puts the button where the grip was, and it is now white so it stands out over any screen; the frames and KB/s figures sit one above the other to keep the bar narrow',
			'A green, amber or red dot beside the figures shows how the connection is doing; every icon has a tooltip; the bar snaps to the top centre when dropped near it',
			'Ctrl+Alt+Home collapses or expands the floating control (never sent to the machine), and where you leave it is remembered for each machine, starting from your last placement on a new one'
		]
	},
	{
		version: '0.5.2',
		testing: {
			kind: 'steps',
			steps: [
				'Pop-out window with a mouse: drag the bar by its grip, tap the grip to collapse it into the button, drag the button to another edge, tap it: the bar opens beside it; close and reopen the window: it is where you left it',
				'Watch the frames and speed figures for a minute: the bar keeps its width',
				'Phone in full screen: the button opens the sheet with every action; copy files on the machine: the button shows a badge',
				'With a console tab open, update the server, then click to another page: it loads normally, no Error 500'
			]
		},
		changes: [
			'Floating desktop controls: one bar with a grip on the left (drag it anywhere, tap to collapse) and Close window or Leave full screen on the right next to Disconnect; collapsed it is the round button you can drag to any edge, with a badge when files or clipboard text are waiting; where you leave it is remembered on each device. Phones keep the button and its sheet',
			'The frames-per-second and speed figures keep a fixed width, so the bar no longer grows and shrinks',
			'After a server update, the next click loads the new version instead of showing Error 500'
		]
	},
	{
		version: '0.5.1',
		testing: {
			kind: 'steps',
			steps: [
				'Pop-out window with a mouse: the floating bar has Download, Upload, Transfers, Clipboard, Keys, Display, Settings and Disconnect',
				'Copy two files on the machine while in the pop-out and in full screen: “2 files copied on the machine · Download” appears, and the download is one zip',
				'Full screen on a phone: the controls button’s sheet has the same actions; a toast shows inside full screen',
				'Open a share link as a guest with control: Keys (Ctrl+Alt+Del) and Display work, and Disconnect asks first'
			]
		},
		changes: [
			'Every desktop view now has every session feature: the pop-out window and full screen get Download, Upload, Transfers, Clipboard, Keys with Ctrl+Alt+Del, Display, Settings and Disconnect, with session notices shown over the screen (toasts too, inside the browser’s own full screen)',
			'When files are copied on the machine, every view shows “2 files copied on the machine · Download”; several files download as one zip and the button says so',
			'Share-link guests get the Keys menu, display switch and picture settings within their link, and Disconnect asks first',
			'After the desktop drops, the session stops asking the machine for copied files every two seconds and backs off instead'
		]
	},
	{
		version: '0.5.0',
		testing: {
			kind: 'steps',
			steps: [
				'Windows (AUADRNBK00007), desktop in Firefox: drop a file on the screen; it lands in the user’s Downloads, BMuster, the tray shows a notice, and Ctrl+V in an Explorer folder pastes it',
				'Copy a file in Explorer on the machine: Download appears in the session bar and downloads it; copy two and they come as one zip',
				'Ask your AI assistant where the disk space went on fedora (it uses get_storage, no approval); ask it to clear the safe items: an approval card shows each item and size',
				'Run Get-CimInstance -ClassName Win32_Nope; "after" on Windows from Commands: it shows Finished with errors (1); and Uptime from saved commands works',
				'Account: Sign out everywhere else; Settings, General: the Recovery panel shows server.env, the backups folder and the reset commands; the console works with no errors in the browser console'
			]
		},
		changes: [
			'Files through the remote session: drop files on the remote screen (or Upload files) and they land in the signed-in person’s Downloads, BMuster folder and on the machine’s clipboard, so Ctrl+V pastes them into any folder; files copied on the machine show as Download in your browser (zipped when several). A dropped file can no longer replace your session',
			'AI assistants and storage: get_storage reads the machine’s cached disk analysis (biggest folders, largest files, safe clean-ups) without running commands; rescan_storage refreshes it; clean_up_storage asks to clear items from BMuster’s safe list and always waits for your approval',
			'Honest results: a PowerShell command that writes errors but exits 0 now shows Finished with errors (N). The starter saved commands fail loudly, Uptime no longer needs WMI, and AI assistants see Runs at once or Needs a person’s approval for each saved command',
			'Security: strict browser security headers (no framing, a Content-Security-Policy, HSTS when BMuster serves its own HTTPS); a Windows server’s data folder is limited to SYSTEM and Administrators; a Recovery panel in Settings says what to back up; Sign out everywhere else on your Account page',
			'Getting back in: bmuster-server reset-password and reset-two-factor run on the server itself (Linux, Windows and Docker). Questions and answers at bmuster.com/faq cover these, AI set-up, approvals and saved commands'
		]
	},
	{
		version: '0.4.34',
		testing: {
			kind: 'steps',
			steps: [
				'Firefox, pop-out desktop on Windows: copy text on your computer, click the remote screen, Ctrl+V into Notepad; then right-click Paste works too',
				'Commands, Saved commands: switch on Disk space and Check for updates; run each on Windows and Fedora from Run command, Saved command',
				'Allow Disk space for AI without approval, then ask your assistant for disk space on fedora: it runs straight away; ask for something else: it waits on Approvals',
				'Run a slow command (Check for updates) and open the machine: In use links to its output, which grows while it runs; the assistant sees it too',
				'Open a share link in a private window: the guest connects; Groups shows People and Machines tabs'
			]
		},
		changes: [
			'Clipboard: press Ctrl+V in the remote screen to paste text copied on your own computer, in every browser (Firefox and Safari included), the pop-out window and share links; no permission prompt. Right-click Paste on the machine pastes what was last copied there',
			'Saved commands: admins write scripts once (per system, with typed parameters passed safely, and a reads-only or changes-the-machine label) on Commands, Saved commands; anyone allowed runs them in two clicks. Eight read-only starters ship switched off: updates, disk space, uptime, top processes, service status, recent errors, network settings, installed software',
			'AI assistants can list and run saved commands; one an admin marks as allowed runs without approval (capped at 60 an hour per connection, with a switch in Settings to turn this off), the rest wait on Approvals. Settings, AI assistants shows how many machines the AI can see and can grant All machines in one tap',
			'Commands: a running command’s output is visible while it runs, to you on the results page and to AI assistants, and a machine’s In use line opens it; the approve confirmation is one short sentence',
			'Share links work again (guests’ requests were refused as cross-site). Groups has People and Machines tabs. The Manual install join code is centred. The Updates page only notes a server update while one runs or when it failed. Notices have rounded corners. The server logs when a session’s connection drops'
		]
	},
	{
		version: '0.4.33',
		testing: {
			kind: 'steps',
			steps: [
				'Access, Rules: give your AI group AI can view on one machine group and AI commands on another; the form explains each permission',
				'Ask your assistant to list machines: both groups appear; ask it to run a command on a view-only machine: it is refused with the reason, nothing waits for approval',
				'Account or Settings, AI assistants: How to connect shows each assistant with this server’s address and working Copy buttons, on a phone too'
			]
		},
		changes: [
			'AI assistants: a new AI can view permission lets an assistant list and read machines without being able to ask for commands; AI commands (with approval) now includes viewing, so existing rules keep working. Every permission on the access rule form now says what it allows',
			'AI assistants: the help panel has step-by-step instructions for Claude Code, Codex, claude.ai, ChatGPT, VS Code, Cursor and others, with this server’s address and Copy buttons, and bmuster.com/ai-assistants has the same public guide'
		]
	},
	{
		version: '0.4.32',
		testing: {
			kind: 'steps',
			steps: [
				'ChatGPT: Settings, Apps and Connectors, Advanced, Developer mode on; Create with https://bmuster.brumley.info/mcp and OAuth; sign in and Allow; ask it to list your BMuster machines',
				'If any assistant fails to connect, the server log shows an oauth line naming the step and reason (npm run diagnostics -- server)'
			]
		},
		changes: [
			'AI assistants: ChatGPT can now connect. BMuster accepts ChatGPT’s published app description and apps that sign in with their own secret, and also answers the discovery addresses some assistants check first',
			'AI assistants: every sign-in step and every refusal is now written to the server log, without tokens, codes or secrets, so a failed connection shows exactly where it stopped'
		]
	},
	{
		version: '0.4.31',
		testing: {
			kind: 'steps',
			steps: [
				'In a terminal: codex mcp login bmuster, approve in the browser; it prints success and codex mcp list no longer says Not logged in; then ask Codex to list your BMuster machines',
				'Signing in to the console, saving settings and other forms still work; nothing else changed'
			]
		},
		changes: [
			'AI assistants: signing in now completes. A built-in web-form check refused the assistant’s final sign-in step on installed servers (Codex: “missing field access_token”); BMuster’s own stricter cross-site check now covers it instead'
		]
	},
	{
		version: '0.4.30',
		testing: {
			kind: 'steps',
			steps: [
				'Account: Set up two-factor sign-in, scan the QR code with your authenticator app (light and dark theme), enter the first code; save the 10 recovery codes with Download and Copy',
				'Sign out and in: after the password, the code step opens the number pad on a phone and accepts the current code once only; try a recovery code typed in lower case',
				'Settings, Security: choose Required for admins; another admin without it is taken to set-up at their next sign-in',
				'More than 10 minutes after signing in, start a Commands run or approve an AI request: it asks for your authenticator code',
				'Users: Reset two-factor on another person, with confirmation; Activity shows each step'
			]
		},
		changes: [
			'Two-factor sign-in: turn on an authenticator app (Google or Microsoft Authenticator, 1Password, Bitwarden and others) from your Account page by scanning a QR code, and keep 10 single-use recovery codes for a lost phone',
			'Settings, Security: require two-factor sign-in for admins or for everyone who signs in with a password. New servers require it for admins; servers that update stay off until you choose. People who sign in through Microsoft 365 or Authentik are never asked',
			'With two-factor on, the check before a Commands run or an AI approval asks for your authenticator code instead of your password',
			'Admins can reset someone’s two-factor on the Users page; a host command resets it for a locked-out last admin (see the hosting guide)'
		]
	},
	{
		version: '0.4.29',
		testing: {
			kind: 'steps',
			steps: [
				'With an assistant connected (0.4.27 steps), ask it to check something on one machine, such as uptime: a notice appears in BMuster; open it, check the command and machine, Approve within 45 s; the assistant answers with the output',
				'Ask for another command and wait over a minute before approving: the assistant keeps checking and still gets the output',
				'Deny one with a note: the assistant reads the note; Edit one then approve: the assistant sees what actually ran',
				'Leave one for 10 minutes: it expires and the assistant is told; Activity shows each request and decision as you via the assistant',
				'Approve from your phone: the card fits, the decision bar sits above the home bar, and it asks for your password after 10 minutes'
			]
		},
		changes: [
			'AI assistants can now ask to run commands on your machines. Nothing runs until a person approves it in BMuster: the Approvals page shows the exact command, every machine, the shell and the assistant’s reason, with Approve, Edit then approve, or Deny with a note the assistant reads',
			'Approving asks for your password if you signed in more than 10 minutes ago; requests nobody decides expire after 10 minutes; at most 10 machines per request; every request, decision and result is in Activity as you via the assistant',
			'A notice appears in every open BMuster tab when a request arrives, and an optional email notification rule can tell you too. If you approve within 45 seconds the assistant gets the output straight away; otherwise it keeps checking until the command finishes',
			'Settings, AI assistants: choose who may approve (the person who asked, an approvers group, or both)'
		]
	},
	{
		version: '0.4.28',
		testing: {
			kind: 'steps',
			steps: [
				'As an admin on a server older than 14 days with machines: the slim line shows at the bottom of Machines on desktop and phone, and nowhere else',
				'Not now hides it; as a member it never shows; Donate opens bmuster.com/donate in a new tab'
			]
		},
		changes: [
			'A small donation reminder for admins at the bottom of the Machines page, from a server’s 14th day: Donate opens bmuster.com/donate (GitHub Sponsors or PayPal), Not now hides it for 5 days, I’ve donated hides it for 90. It never shows to members, guests or on the managed computers, and BMuster sends nothing about it'
		]
	},
	{
		version: '0.4.27',
		testing: {
			kind: 'steps',
			steps: [
				'Settings, AI assistants: make a user group with you in it, choose it, turn it on; read the help panel and copy the address',
				'Access: add a rule giving your group AI commands on one machine group (admins do not get it automatically)',
				'Claude Code: claude mcp add --transport http bmuster https://bmuster.brumley.info/mcp, then /mcp to sign in; the consent screen names the assistant; ask it to list your machines',
				'claude.ai (or another assistant): add https://bmuster.brumley.info/mcp as a custom connector, sign in, ask about one machine; only machines your rule opens appear',
				'Activity shows the connection and each tool call as you via the assistant; Account, Disconnect ends it at once; Settings, Stop all AI access ends every connection'
			]
		},
		changes: [
			'AI assistants (MCP): connect Claude, ChatGPT or any other assistant that supports MCP to BMuster, so it can list your machines and read their details. Off by default: turn it on in Settings, AI assistants',
			'AI assistants: an assistant only sees machines an access rule opens to AI (the new AI commands permission), signs in through BMuster with your approval, and can be disconnected from your Account page or stopped for everyone in Settings',
			'AI assistants: Activity shows what each assistant did as you, and a banner shows while one is connected. Asking to run commands, with your approval each time, comes next'
		]
	},
	{
		version: '0.4.26',
		testing: {
			kind: 'steps',
			steps: [
				'Update the server, then wait until both machines report 0.4.26 (older agents are skipped as too old)',
				'Machines: press Select, tap a group chip, Select all, untick one; the bottom bar shows the right count on desktop and phone',
				'Run hostname on Windows and Fedora together: one box per system, Review lists both, the confirm names the count; both rows end succeeded with the right output',
				'Run a failing command (exit 1) and one with a 5 s time limit that sleeps 30 s: rows show failed and timed out; Run again on failed and offline opens with just those',
				'Wait 10 minutes after signing in, start a run: it asks for your password first; a wrong password is refused',
				'Switch a machine off, run on it: its row shows Offline; Activity shows the run start, each result and the end'
			]
		},
		changes: [
			'Commands: run one command on many machines at once. On Machines, press Select, tick machines or pick groups (and Windows, Linux, Online), Select all, then Run command',
			'Commands: review every machine and the exact command before it runs, confirm with the machine count, and enter your password if you signed in more than 10 minutes ago',
			'Commands: watch each machine’s result live, see its output, cancel, or run again on the ones that failed or were offline; past runs are on the new Commands tab',
			'Access: a new Run commands permission, separate from Terminal; admins have it everywhere, anyone else needs an access rule'
		]
	},
	{
		version: '0.4.25',
		testing: {
			kind: 'steps',
			steps: [
				'Windows: in Explorer, right-click C:\\Program Files\\BMuster\\bmuster-agent.exe, Properties, Details: it shows BMuster, BMuster agent and 0.4.25',
				'Windows: on a machine where Microsoft Defender blocks the agent, the install line stops with the BMuster message about Protection history and installs nothing'
			]
		},
		changes: [
			'Windows install: when Microsoft Defender or another antivirus blocks the downloaded agent, the install line now stops with a plain reason and points to Protection history, instead of a confusing second error',
			'Windows: the agent program now carries its name, publisher, description and version (Properties, Details), which antivirus products look for'
		]
	},
	{
		version: '0.4.24',
		testing: {
			kind: 'steps',
			steps: [
				'Windows: copy text in Notepad on the machine; it should be on your device’s clipboard (phone: after one tap in BMuster, with “Copied from the machine”)',
				'Phone to Windows: copy in Notes, open the BMuster keyboard, tap the keyboard’s clipboard suggestion (or long-press, Paste); see “Ready to paste on the machine”, then right-click, Paste in Notepad',
				'Desktop browser: press Allow clipboard sharing once, copy something on your computer, click back into BMuster, then right-click, Paste on the machine',
				'Fedora KDE signed in: the same both ways; then lock the screen and check the Clipboard tab says it is not available while locked',
				'Phone, zoomed Trackpad: with the whole height on screen, moving up or down never pans; pushing the cursor into an edge pans one to one, pulling back stops at once, holding still at the edge creeps',
				'Updates page: the confirmation is short, the notes show as headings and lists, and the update wait covers the whole screen'
			]
		},
		changes: [
			'Clipboard shared both ways while you control: copy on the machine and it is on your device; copy on a desktop browser and paste on the machine; on a phone, paste into the BMuster keyboard to send it',
			'Copy and paste on Linux desktops through the direct screen path (KDE, GNOME, Sway, Hyprland and other Wayland desktops, and X11), refused while the machine is locked',
			'Phone, zoomed Trackpad: an axis that fits never pans, the picture never slides past its edges, the cursor pushes the view, and a still finger at the edge creeps it along',
			'The update confirmation says only what the update does, and the release notes show as headings and lists',
			'While the server updates, the wait screen covers the whole console'
		]
	},
	{
		version: '0.4.23',
		testing: {
			kind: 'steps',
			steps: [
				'Phone, Trackpad: tap once on a desktop icon (one click), tap twice and release to open it (double click), then tap and touch-and-hold on a window title bar and drag it (it moves, it does not maximise)',
				'Phone, Fixed cursor: the same three taps; no crosshair shows over the cursor',
				'Phone, Trackpad zoomed in a long way: push the cursor to each edge and hold your finger still; the view keeps panning with the cursor until you drag it back towards the centre'
			]
		},
		changes: [
			'Phone, Trackpad and Fixed cursor: tap twice and release to double click; tap, then touch and hold to press and drag with no extra click',
			'Phone, Trackpad while zoomed: the cursor stays on screen, and holding it near an edge keeps panning like a joystick until you move it back',
			'Fixed cursor mode no longer draws a crosshair over the cursor'
		]
	},
	{
		version: '0.4.22',
		testing: {
			kind: 'steps',
			steps: [
				'Phone: tap Connect on the desktop tab; it should go straight into full screen, and outside full screen only Full screen and Disconnect show',
				'Phone, trackpad mode: tap twice quickly to open a folder (double click); tap, then tap and hold to drag a window',
				'Phone: pick Fixed cursor in the sheet’s Session tab; drag to move the picture under the centred cursor and reach every corner',
				'Phone: pinch in, then move the cursor towards an edge; the picture should pan to follow',
				'Phone: turn the phone in full screen; the picture should refit and stay sharp; change Quality in the sheet and see it apply at once',
				'Leave Quality on Auto on a good link; the Picture tab should reach Auto (Extra high) within a few seconds',
				'Desktop browser: move the mouse over the picture; the cursor should follow with no lag and change shape over text and window edges',
				'Desktop browser: Pop out the desktop into a window, resize it, then Bring it back',
				'Copy and paste: send text to Windows and to the signed-in Fedora KDE desktop, then copy text on each and Get from machine (KDE needs Plasma 6.5.3 or later)',
				'Share link: create one from a machine’s Overview, open it in a private window, enter a name, connect; the machine shows the guest’s name; check Activity, then End now',
				'Overview on the phone: scroll down and wait 10 seconds; it should stay where you scrolled',
				'Restart a machine during a session; the badge and tabs should show Reconnecting, then Offline, then reopen by themselves',
				'Windows: the Overview Display card lists the monitors, and the Start menu BMuster entry opens the local page without a console window'
			]
		},
		changes: [
			'Share links: give someone without an account time-limited access (15 minutes to 7 days) to one machine; they enter their name, the machine shows who is connected, and every use is recorded with their address',
			'Copy and paste on the remote desktop (Windows, X11 and signed-in Wayland desktops), from a Clipboard tab or button',
			'The remote cursor is drawn by your own computer, so it follows the mouse with no lag',
			'Pop out a desktop into its own resizable window, and keep several open at once',
			'Phones go straight into full screen when you connect, with a simpler page outside it',
			'Phone gestures: double tap to double click, double tap and hold to drag, the picture pans to follow the cursor while zoomed, and a new Fixed cursor mode; one Touch input choice everywhere',
			'Auto quality aims for the best picture the link holds, up to Extra high, and shows the level it picked; quality changes apply at once in full screen and after turning the phone',
			'The machine Overview no longer jumps back to the top while its figures refresh',
			'Windows: the Display card lists the monitors, and the Start menu entry opens the local page without a console window',
			'Quieter agent logs: proxy error pages are no longer copied in, repeats fold into one line, and diagnostics can page back through the whole week',
			'Release notes list what to test on real machines'
		]
	},
	{
		version: '0.4.21',
		testing: { kind: 'none' },
		changes: [
			'Phone desktop: the menu button sits on any edge and opens a larger panel (a bottom sheet in portrait, a side panel in landscape) with Keys, Picture, Screen and Session tabs',
			'Phone desktop: pinch to zoom and pan the picture, long press for a right click, and an easier double-tap and drag',
			'Online status is the same everywhere: Reconnecting shows at once when a machine drops, every tab follows it live, and pages catch up when you come back to them'
		]
	},
	{
		version: '0.4.20',
		testing: { kind: 'none' },
		changes: [
			'Windows: no more black console window at sign-in, and the tray icon appears within seconds, waits for the taskbar and always runs the current version',
			'Windows: the text cursor (I-beam) shows over white areas such as Notepad',
			'KDE Plasma: capital letters type as capitals, also at the lock screen, and Caps Lock is respected',
			'Terminal: turning the phone re-wraps the lines to the new width, and Windows consoles no longer leave stale breaks',
			'Phones: the machine header, Storage and the Table view stay inside the screen; In use sits under the name',
			'Phones: tab rows show they scroll, and pages use more of the screen',
			'New machines stay awake on mains power by default'
		]
	},
	{
		version: '0.4.19',
		testing: { kind: 'none' },
		changes: [
			'On Windows, the BMuster tray icon now appears for everyone already signed in, within about a minute, running as that person and never with administrator rights',
			'Windows shows the BMuster radar as the tray icon (with a red dot while someone is connected) and as the program icon'
		]
	},
	{
		version: '0.4.18',
		testing: { kind: 'none' },
		changes: [
			'Storage clean-up: a fixed list of known-safe items for each system (temp folders, update caches, crash dumps, Recycle Bins, package caches, old journal entries and more), each sized first, ticked, confirmed and recorded in Activity with the space freed',
			'Low disk alerts: a drive at 90% or more shows on the Machines list (with a Low disk filter) and on the machine, and can send an email',
			'Rescan now answers at once: the Storage tab shows the machine being asked, or that it is already scanning',
			'On KDE Plasma desktops, All screens and click placement follow the real monitor layout',
			'The machines CSV export leaves out CPU and memory use, which change second by second; Linux disks are listed once per file system, and Windows graphics cards are found even when WMI is damaged',
			'The text on the update screen is no longer squeezed onto several lines'
		]
	},
	{
		version: '0.4.17',
		testing: { kind: 'none' },
		changes: [
			'A new Storage tab shows where disk space goes on each machine, from a slow, low-priority background scan that is ready before you need it, even on a full disk',
			'Desktop picture: High keeps full colour detail, and a new Extra high setting is close to native for text',
			'Fixed: on Linux machines captured from the graphics card, scales below 100% showed a black screen',
			'The on-screen notice folds to a small pill after a few seconds and opens again under the pointer; on Wayland desktops the tray icon, a notification and the tray menu show who is connected, with Disconnect',
			'The agent page on each machine shows who manages it, who is connected right now and the command to remove BMuster, before any sign-in; removing it at the machine is recorded in Activity',
			'Tray helpers pick up a new agent version by themselves, without signing out'
		]
	},
	{
		version: '0.4.16',
		testing: { kind: 'none' },
		changes: [
			'Fixed: the Windows remote desktop dropped a moment after the first picture, so the screen froze and could not be controlled',
			'While the server updates, the Updates page says what is happening, counts down the usual minute and says the page reloads by itself',
			'The BMuster is available notice no longer shows during an update or on the Updates page',
			'The Windows SendInput self-check no longer reports a false failure'
		]
	},
	{
		version: '0.4.15',
		testing: { kind: 'none' },
		changes: [
			'New icon: a round night radar with no tile, the same drawing at every size; the Linux tray draws it sharp at any panel size',
			'One loading spinner everywhere: the icon come alive, with the beam turning and the contacts lighting up',
			'The machines CSV export carries every detail the machine page shows: graphics cards, disks, network adapters, display, hardware and OS details',
			'The machine Overview shows network adapters with MAC addresses, graphics vendor and driver, uptime and power',
			'The join page talks about enrolling a computer with an enrolment code, and the sign-in page links to it',
			'Fixed: installing on Windows 10 stopped with Access is denied while setting the service’s restart rules'
		]
	},
	{
		version: '0.4.14',
		testing: { kind: 'none' },
		changes: [
			'Add a Test channel: a built-in Test machine group gets agent test builds (tags like v0.4.15-test.1) straight away, while every other machine stays on full releases. The Updates page shows the channel of each machine.'
		]
	},
	{
		version: '0.4.13',
		testing: { kind: 'none' },
		changes: [
			'The Linux tray icon now starts in signed-in desktops on SELinux machines such as Fedora, where 0.4.12 could not start it.'
		]
	},
	{
		version: '0.4.12',
		testing: { kind: 'none' },
		changes: [
			'A machine with two or more screens offers All screens: every monitor in one wide picture at its real position, so you can drag a window from one screen onto the next.',
			'On GNOME, clicks now land exactly on stacked or scaled screen layouts, using the desktop’s own arrangement.',
			'The Linux applications menu and startup entries show the BMuster icon.'
		]
	},
	{
		version: '0.4.11',
		testing: { kind: 'none' },
		changes: [
			'On a phone or tablet in full screen, a round floating button replaces the top bar: drag it to either edge and it stays there, and a tap opens the keys, the phone keyboard, touch or trackpad, screens, picture settings and Disconnect.',
			'Full screen works on iPhone too: where the browser cannot make the page full screen, the desktop fills the window instead.'
		]
	},
	{
		version: '0.4.10',
		testing: { kind: 'none' },
		changes: [
			'On Linux machines captured directly from the graphics card, windows the desktop draws on a separate hardware layer (as GNOME does for some apps, such as LocalSend) now show in place, instead of missing or stretched across the screen.'
		]
	},
	{
		version: '0.4.9',
		testing: { kind: 'none' },
		changes: [
			'The console starts in light mode. Choosing System or Dark is remembered in that browser.',
			'A new BMuster icon: a light radar with a sweeping beam, the same everywhere: the browser tab, phone home screens, the console logo, the agent’s local page and the Linux tray.'
		]
	},
	{
		version: '0.4.8',
		testing: { kind: 'none' },
		changes: [
			'On Linux, the BMuster tray icon now appears for everyone already signed in at a desktop, not only after their next sign-in, and its startup entry always points at the current version.',
			'A new self-check, “Tray icon in each signed-in desktop”, says for each signed-in person whether the startup entry, the tray helper and a tray to show it in are all there.'
		]
	},
	{
		version: '0.4.7',
		testing: { kind: 'none' },
		changes: [
			'Connecting to a machine whose screen has gone dark wakes it, and the screen stays on (and does not lock) while you control it. A laptop with its lid closed says so.',
			'A machine does not idle-sleep while any remote session is open on it; sleep someone asks for at the machine still works.',
			'The Keys menu is compact: the everyday shortcuts are small buttons, and More opens the rest, the custom combination and Release all keys.',
			'While the server updates, the Updates page shows the radar alone; release notes show the newest version, with earlier versions folded away.'
		]
	},
	{
		version: '0.4.6',
		testing: { kind: 'none' },
		changes: [
			'The remote desktop has a Keys menu at every screen size: Ctrl+Alt+Del, the Windows or Super key, Alt+Tab, Alt+F4, lock, show desktop, Print Screen and more, labelled for the machine’s system, plus any combination you build and Release all keys.',
			'On Linux, Ctrl+Alt+Del asks first, because at a text console it restarts the machine.',
			'Sessions cut off by a server update or restart are now recorded as ended when the server starts, instead of showing as running for ever.'
		]
	},
	{
		version: '0.4.5',
		testing: { kind: 'none' },
		changes: [
			'On Linux, the agent’s program files move to /opt/bmuster and its data stays in /var/lib/bmuster, so systemd may start its session helpers on SELinux machines such as Fedora. Installed agents move themselves on their next start.',
			'A self-check that is refused by the system’s security policy runs once per agent version, so the machine is not shown a security alert every six hours.',
			'Add Stay awake on mains power to each machine’s Manage page: the machine does not idle-sleep while plugged in (USB-C chargers included) and sleeps normally on battery.',
			'Show a calm radar and a soft loading veil while the server updates and restarts, while logs, checks and files load, and while a desktop connects.'
		]
	},
	{
		version: '0.4.4',
		testing: { kind: 'none' },
		changes: [
			'On Linux, each terminal, command, file and desktop session’s helper now connects back to the agent over its own private socket. systemd is no longer handed the agent’s terminal or pipes, which SELinux (as on Fedora) refuses and which stopped those sessions from starting.',
			'The self-checks “Unit connects back to the agent” and “Terminal unit with its own pty” replace the two checks that tested the old way.'
		]
	},
	{
		version: '0.4.3',
		testing: { kind: 'none' },
		changes: [
			'Agents check what they can do on their machine a minute after they start, every six hours and after a failed session, and Manage shows each check passing or failing with the reason. Admins can run them again with Run checks.',
			'When the agent crashes or stops unexpectedly, the reason and its last messages are recorded and sent to the server after it restarts.',
			'Manage lists recent sessions with the steps each one took, and desktop sessions report their frame rate, timings and capture method every 30 seconds.',
			'Windows machines send their desktop helper’s log and, after a failure, the related Windows event log entries; the Display card shows the Windows build, console session, screens and Ctrl+Alt+Del policy.',
			'The diagnostics command line can follow logs, show checks and sessions, watch a machine, and print raw JSON.'
		]
	},
	{
		version: '0.4.2',
		testing: { kind: 'none' },
		changes: [
			'Show SELinux’s mode and the agent’s and systemd’s security contexts on the Display card.',
			'When a session fails to start, also send the SELinux and other audit denials from the last 15 minutes.',
			'Send the console capture helper’s errors to the server, and run the startup diagnostics when it fails to start.'
		]
	},
	{
		version: '0.4.1',
		testing: { kind: 'none' },
		changes: [
			'Agents send their logs to the server all the time, keeping them while offline, so Manage shows a machine’s logs even after a crash or restart.',
			'Turn on verbose logging for one machine for up to four hours from Manage.',
			'Show each machine’s screen setup (session type, desktop, graphics cards, input support) on a new Display card.',
			'Add read-only diagnostics tokens in Settings so support tools can read machine logs and reports.',
			'Linux machines on Wayland now show the sign-in screen, the lock screen and text consoles, and can be controlled without approval at the machine.',
			'The server updates itself completely, including its launcher and runtime, and rolls back a release that does not start. Servers on 0.3.x need the installer run once more to move to this.',
			'Agents update their own launcher and roll back to the previous version if a new one cannot start.',
			'The install script checks the release signature before installing.'
		]
	},
	{
		version: '0.3.3',
		testing: { kind: 'none' },
		changes: [
			'Keep the Updates page open while the server restarts, and reconnect automatically when it returns or rolls back.'
		]
	},
	{
		version: '0.3.2',
		testing: { kind: 'none' },
		changes: [
			'Retry temporary server update check failures and make failed checks retry automatically.',
			'Show an inconclusive update status when GitHub cannot confirm the latest release.'
		]
	},
	{
		version: '0.3.1',
		testing: { kind: 'none' },
		changes: [
			'Make Quick join the primary path on Add a machine, with manual installation kept below it.',
			'Add recent agent logs and bounded Linux service diagnostics to each machine’s Manage page.',
			'Fix the Wayland approval action so its request reaches the agent and shows progress.',
			'Simplify the Machines table by removing CPU, memory and disk columns.'
		]
	},
	{
		version: '0.3.0',
		testing: { kind: 'none' },
		changes: [
			'Add a user-session tray shortcut to local agent management.',
			'Add approved screen sharing and remote input for signed-in Wayland desktops.',
			'Add signed server application updates with manual checks, startup recovery and live agent rollout status.'
		]
	},
	{
		version: '0.2.1',
		testing: { kind: 'none' },
		changes: [
			'Keep support-code entry compact with grouped digits, and give the following steps more room.'
		]
	},
	{
		version: '0.2.0',
		testing: { kind: 'none' },
		changes: [
			'Add phone support enrolment at /join with short-lived codes and scam warnings.',
			'Show themed error pages with recovery actions and server error references.',
			'Include the remote terminal, files, X11 desktop, access rules and signed agent updates built during initial development.'
		]
	}
] as const satisfies readonly [Release, ...Release[]];
