<p align="center">
  <img src="desktop/src-tauri/icons/128x128.png" width="88" alt="OpenHotline logo">
</p>

<h1 align="center">OpenHotline</h1>

<p align="center">
  <strong>Your whole team on one phone line. As many agents as you like.</strong><br>
  The phone system for your support hotline, on desktop, mobile and in the browser. Open source, self-hosted.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0f766e" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/web%20%C2%B7%20Windows%20%C2%B7%20Android-0f766e" alt="Web, Windows, Android">
  <img src="https://img.shields.io/badge/self--hosted-Docker%20%C2%B7%20Debian-0f766e" alt="Self-hosted: Docker or Debian">
</p>

<p align="center">
  <strong>English</strong> · <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <img src="docs/captures/appel-entrant.webp" alt="Incoming call: the caller's details show up before you even pick up">
</p>

> The interface is in French; the screenshots below show it as your agents will see it.

---

OpenHotline registers **once** on your SIP phone line and rings **as many agents as you need**, wherever they are. Each agent opens the app and takes calls, with no SIP settings to type in.

- **Pick up knowing who's calling**: name, company, last call and last note appear as soon as the phone rings.
- **No call slips through**: missed calls are tracked until someone calls back, with voicemail and a music-on-hold queue.
- **Run your hotline live**: who's waiting, who's talking to whom, who's on a break.
- **Prove your service level**: detailed statistics, and monthly reports emailed to your clients automatically.
- **Your server, your data**: open source (MIT), hosted on your own machine, no per-seat subscription.

## Answer, take notes, move on

Every available agent rings at once; the first to pick up takes the call. During the call: mute, hold, keypad, **transfer to a colleague**, one-click call reason, and a note saved automatically when you hang up.

<p align="center">
  <img src="docs/captures/en-communication.webp" alt="On a call: call reason, note and call controls">
</p>

## A call log that works for you

Every call is recorded: who answered, when, how long the caller waited, how long it lasted, and the note. Missed calls stay red until someone calls back. One click on *I'll handle it* and your colleagues know it's taken care of. Voicemail messages play right from the list.

<p align="center">
  <img src="docs/captures/historique.webp" alt="Call log with filters, missed calls and voicemail">
</p>

## Live supervision

One screen (full-screen ready for a wall TV) shows callers waiting and for how long, ongoing conversations and each agent's status. **Priority clients** jump the queue, with a distinct ringtone.

<p align="center">
  <img src="docs/captures/supervision.webp" alt="Supervision: callers waiting, ongoing calls, team status">
</p>

## Numbers, and reports that send themselves

Answer rate, average wait, callback delay, peak hours, calls per agent and per reason, the clients who call most: from 7 days to 12 months. Each client group gets **its monthly report by email on the 1st**, subsidiaries included (also as PDF and Excel).

<table>
  <tr>
    <td><img src="docs/captures/statistiques.webp" alt="Statistics dashboard"></td>
    <td><img src="docs/captures/rapports.webp" alt="Monthly reports per parent company"></td>
  </tr>
</table>

## Your clients, neatly organized

A contact book shared by the whole team: contacts with several numbers, parent companies and subsidiaries, switchboard numbers. When the phone rings, the app shows "Durand Lyon · Durand group". Import from Excel (CSV) with a preview.

<p align="center">
  <img src="docs/captures/societes.webp" alt="Parent companies, subsidiaries and priority clients">
</p>

## Wherever your agents are

- **Browser**: nothing to install, Chrome or Edge is enough.
- **Windows**: a real app that sits in the system tray, starts with the PC, jumps to the front on every call and answers the F9 / F8 shortcuts even in the background.
- **Android**: the phone rings **even when locked, without Google or Firebase**. Your own server acts as the notification server.

<p align="center">
  <img src="docs/captures/mobile.webp" alt="Mobile app: incoming call, call log, dark mode">
</p>

## Your brand

Name, logo and theme (five presets or your own color) are set from the app and applied instantly for the whole team. Each agent picks light or dark mode. The Windows and Android apps can be built with your brand too.

<table>
  <tr>
    <td><img src="docs/captures/apparence.webp" alt="Appearance settings: name, theme, logo"></td>
    <td><img src="docs/captures/historique-sombre.webp" alt="The app in dark mode"></td>
  </tr>
</table>

## And also

| | |
|---|---|
| **Opening hours** | Several time slots per day, French public holidays in one click, one-off closures, *force open / closed* mode. |
| **Voice greetings** | *Hotline closed* and *Nobody available* messages recorded with your mic, right from the app. |
| **Wrap-up time** | A few ring-free seconds after each call to finish your note. |
| **Line alert** | A red banner for everyone and an email to managers if the phone line goes down. |
| **Keyboard shortcuts** | F9 answer, F8 hang up, Ctrl+M mute, dial from the keyboard. |
| **Security** | Two-factor sign-in (authenticator app or passkey), lockout after 5 wrong passwords, outgoing calls restricted to standard French numbers. |
| **GDPR** | Automatic deletion of old data, after the period you choose. |

## How it works

```
  Callers ──► SIP line ──► your OpenHotline server ──► all your agents
              (a single     Asterisk + API + PostgreSQL     browser · Windows · Android
              registration)
```

Only your server is registered with the carrier: agents connect to it, not to the carrier, so your line no longer limits their number. An administrator creates an agent with a name and a password; the phone account is generated automatically.

## Get started

You need a small **Debian 12 or 13** server with a public IP (an entry-level VPS is enough), a domain name and the credentials of your SIP line (tested with OVH).

```bash
git clone https://github.com/QuentinPN/openhotline.git && cd openhotline
sudo bash deploy/debian/install.sh
```

The script asks a few questions, then installs everything: telephony, database, HTTPS, firewall, daily backups. Allow about twenty minutes. Docker works too.

| Documentation (in French) | |
|---|---|
| [Step-by-step setup](docs/MISE-EN-SERVICE.md) | For whoever installs it, from the phone line to the first call. |
| [Agent guide](docs/GUIDE-AGENT.md) | Get started with the app in 5 minutes. |
| [Installation and operations](docs/INSTALLATION.md) | Docker, Debian, backups, branding, updates, development. |
| [Android app](mobile/README.md) | Installing and building the mobile app. |

## License

OpenHotline is free software, released under the [MIT license](LICENSE).
