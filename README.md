<p align="center"><img src="branding/axel-logo.png" alt="Axel" width="560"></p>

# Axel for the Echo Spot

Axel is a voice companion with expressive eyes (formerly jaxels; file names and links still say jaxels). This repository holds the Echo Spot (1st gen, "rook") version: a
launcher for LineageOS 18.1 that runs the Axel brain on the Spot itself, shows the eyes fullscreen, owns the hardware
buttons and updates itself from this repository's releases.

- **Install:** [jaxels-spot/INSTALL.md](jaxels-spot/INSTALL.md)
- **Help test:** [TESTING.md](TESTING.md). Other Spots are what Axel needs most right now.
- **Releases:** each one carries `jaxels-spot.apk` and `jaxels-spot.json` (read by the Spot's updater), the TWRP flash
  zip, the uninstall zip, the installer page (`jaxels-spot-flasher.html`) and the third-party notices.

**Status: beta.** Every release before v1.0.0 is a beta. The current one is v0.5.16 (beta).

## In use

The Spot's round screen, from the simulator (the same page the Spot runs), and the settings on a phone.

<table>
<tr><td align="center"><img src="docs/screens/idle.png" width="200" alt="Resting"><br><sub>Resting</sub></td><td align="center"><img src="docs/screens/happy.png" width="200" alt="Pleased after a thank-you"><br><sub>Pleased after a thank-you</sub></td><td align="center"><img src="docs/screens/weather.png" width="200" alt="Weather: the sky moves, and when rain comes"><br><sub>Weather: the sky moves, and when rain comes</sub></td></tr>
<tr><td align="center"><img src="docs/screens/alarms.png" width="200" alt="Alarms, changed by touch"><br><sub>Alarms, changed by touch</sub></td><td align="center"><img src="docs/screens/timer.png" width="200" alt="A 10-minute timer"><br><sub>A 10-minute timer</sub></td><td align="center"><img src="docs/screens/night.png" width="200" alt="The night clock"><br><sub>The night clock</sub></td></tr>
<tr><td align="center"><img src="docs/screens/purple.png" width="200" alt="“Make your eyes purple”"><br><sub>“Make your eyes purple”</sub></td><td align="center" colspan="2"><img src="docs/screens/phone.png" width="230" alt="Settings on a phone"><br><sub>Settings on a phone</sub></td></tr>
</table>

## Features

- **Its own assistant:** cloud AI or your own home server (Local mode), with web search. It works with or without Home Assistant. Quick requests (timers, volume, music, time) are answered with no AI at all. Spoken answers start sooner: what you said is written down in the pause after you stop, a finished request goes ahead without waiting out the pause (after a phrase like "set a timer for", Axel allows 5.2 seconds of quiet for you to finish), and the answer starts speaking at its first natural break. On a home server, the model reads what goes before your next question while it says the last answer, so it only has to read your question.
- **Live eyes** that react while it listens and talks.
- **Follow-up only when it asks:** after a reply, it keeps listening without the wake word only when the assistant asked you something ("what's your question?"), not after every answer.
- **Wake words:** 13 included (Hey Axel, Hey Computer, Computer, Alexa, Jarvis, Hey Nabu, Okay Nabu, OK Computer, Hey Friday, Hey House, Wheatley, GLaDOS, Marvin). Two can listen at once, and the second can use the other assistant (home server or cloud) or Home Assistant's own Assist. While an alarm or timer rings, just say "stop", no wake word needed.
- **Routines taught by voice:** "When I say movie time, set the volume to 3 and play ocean sounds." Then say "movie time". Routines can also be listed and forgotten by voice.
- **Morning briefing:** stop an alarm or say "good morning" to hear the time, weather, today's calendar and your next alarm.
- **Doom:** say "run Doom" and the real game (doomgeneric, compiled to WebAssembly) plays on the round screen with touch controls: the left half walks and turns, the right half fires and turns, USE opens doors, the cross at the top quits. It starts in E1M1, with sound effects but no music. The shareware episode isn't included: the Spot fetches it from id Software's archive the first time and checks it.
- **Sleep sounds:** 12 kinds made on the device as they play, so they never loop (rain, ocean, wind, stream, fire, crickets, fan, cabin roof, thunderstorm, white, pink and brown noise). Two can play at once. There is also a sleep timer for music ("stop the music in 30 minutes").
- **Baby monitor:** a paired phone listens to the room live. It is off until you turn it on, and the Spot shows when someone is listening.
- **Alarms and timers:** ramping alarms, snooze by voice, repeating alarms, your own sounds and a set loudness. Say "skip tomorrow’s alarm" to skip one morning. Say "turn off my alarms" before a trip: they're kept, and "turn my alarms back on" brings them back. Swipe to the alarms screen, or say "show my alarms", to add, change, skip, switch off or delete them by touch.
- **Night:** a night clock in 4 styles (sleeping eyes, deep red, tonight's moon, hands) with automatic brightness from the light sensor, and a sunrise before an alarm (off, 10, 20 or 30 minutes).
- **Screens:** swipe for the weather, a moving sky for each kind of weather with when rain or snow comes (and official warnings from the US weather service and MeteoAlarm in Europe), a rain map, your calendar by day, week or month (Home Assistant or any iCal link), your to-do and shopping lists, and your home by room. The eyes lead: as you swipe they glance that way, and your next alarm, your list and what's next on the calendar come in as one big card beside the eyes, which move aside and watch it (tap the card for the whole screen). Screens with nothing set up are left out. With no town set, Axel looks up and asks "Which town are you in?"; say it (or "I live in …" any time) and the town comes up on a map with a pin, "Is Springfield, Missouri your town?", to answer yes or no by voice or touch. The screens follow your finger, and go back to the eyes after half a minute untouched. The assistant opens them as it answers: ask "what's the weather in Sunnyvale?" and Sunnyvale's weather comes up, set an alarm and the alarms screen shows it, or just say "show the calendar". Also a music player with lyrics, and cameras by voice.
- **Photo frame:** photos from your phone, Immich albums or Home Assistant's media folders fade behind the time when the Spot sits idle, or when you say "show my photos". Press and hold a photo to hide it or its folder. About once an hour, "On this day" shows photos taken on today's date in earlier years.
- **Lists by voice:** "add milk and eggs to the shopping list", "what's on my to-do list". Kept on the Spot, or in Home Assistant's to-do lists.
- **Look:** 14 eye colours ("make your eyes purple") and 13 fonts for the clock and screens, all built into the Spot.
- **Sounds:** 7 sound packs for the wake, volume, listening-ended, button and microphone sounds, your own sound for each kind, and a voice loudness of its own.
- **Music and video:** YouTube Music (home server), internet radio and podcasts by voice. Lyrics on the player light up word by word: the home server's Whisper listens to each song once and times every word to the singing (in tests, 64 to 92% of the words of a song are heard and the rest placed between them), which also fixes lines whose downloaded timing is off. Spotify Connect, AirPlay, DLNA and casting from Home Assistant. Multi-room with Snapcast: the Spot plays in step with a Snapcast server's other speakers (FLAC or PCM streams). Videos cast to the Spot play on its round screen.
- **Home Assistant:** the Spot shows up by itself over MQTT, with 16 entities (volume, all alarms on or off, night screen, announce, next alarm, now playing, firmware updates…), plus each alarm's own time and switch: change one alarm's time, turn one off on its own, or add one (New alarm). Or, with no broker, as a native **ESPHome device**: Home Assistant finds it on the Wi-Fi, asks for the key shown in Settings, and gets the speaker (with announcements over the music), the Alarms and Bedtime switches, Stop alarm, Goodnight, Good morning, the next alarm, and four alarm slots (change a time, turn one alarm off, or type a time in an empty slot to add one). The Spot is then also a voice satellite for Home Assistant's Assist (announcements, timers). Assist and cameras work too. Say "show my dashboard" to see a Home Assistant dashboard on the round screen, already signed in. Say "answer on the kitchen speaker" and answers play on any speaker Home Assistant knows. The Spot is also a **Bluetooth proxy** for Home Assistant: it passes on the Bluetooth LE devices it hears, such as thermometers, plant sensors and trackers (needs the flash zip of 0.5.7 or newer once). Since 0.5.8 Home Assistant can also connect to up to three Bluetooth devices at a time through it, and pair with them, for devices that need a connection (tried with a real Bluetooth device: connect, read, write, notifications, disconnect).
- **Bluetooth speaker:** say "pair my phone" and pick Axel in your phone's Bluetooth list; for two minutes the Spot accepts pairing by itself, and only then. Your phone's music plays through the Spot, the song shows on the player with play, pause and skip, and it turns down while Axel listens or talks. "Disconnect my phone" ends it. Needs the flash zip of 0.5.11 or newer.
- **Echo cancellation:** Android's echo canceller runs on the wake word's microphone, fed with what the Spot's speaker plays, so it can hear you over its own music (flash zip of 0.5.11 or newer). How much it helps is not measured yet.
- **Calls:** a phone through your phone system or a SIP provider ("call mom", "answer", "hang up"), calls between Spots on the same Wi-Fi, Drop In between Spots that share a household key, and "call for help", which rings your help contacts one after another. Off until you turn it on in Settings.
- **Languages:** it hears you and answers in your language, and the screens are translated into 12 languages.
- **Problem reports:** Settings, Report a problem writes down versions, restarts and recent errors with addresses, links, keys and your own names left out, for you to read and paste into an issue. Axel sends nothing itself.
- **Updates:** signed releases install themselves from GitHub or from Home Assistant's update card. Each one is tested on the Spot before it installs, waits while something plays, and if it doesn't start properly afterwards, the Spot goes back to the version it had.

## Roadmap

- Translated settings page
- Deeper Home Assistant support (photos from Home Assistant media)
- AirPlay 2 groups
- v1.0.0: the first stable release

## Layout

| Path | What it is |
| --- | --- |
| `pc-simulator/` | The Axel brain (Node.js server, `server.mjs` + `lib/`) and its page (`public/`). Runs on a PC as a simulator and on the Spot as is. |
| `jaxels-spot/launcher/` | The Android launcher (Java, no Gradle): home screen, Node service, buttons, loading lights, updater. |
| `jaxels-spot/installer/` | The TWRP installer script, the update-survival script and the first-boot `setup.ps1`. |
| `jaxels-spot/tools/` | Build tools: Node runtime, APK, boot animation, flash zips, installer test. |
| `jaxels-os-motion-preview.html` | Standalone shell preview; the boot animation is rendered from it. |
| `branding/` | Axel's logo: the round icon, the wordmark and the logo with both (SVG, and PNG for pages). |
| `docs/screens/` | The pictures above. |

## Building a release

Needs Python 3, Node.js 24, a JDK 17+, the Android SDK (`platforms;android-30`, build-tools) and Chrome.

```sh
py -3 -I jaxels-spot/tools/node_runtime.py fetch <debs-dir>            # once: Termux Node.js for 32-bit ARM
py -3 -I jaxels-spot/tools/node_runtime.py build <debs-dir> <runtime-dir>
node jaxels-spot/tools/render_bootanimation.cjs                         # boot animation and loading frames
py -3 -I jaxels-spot/tools/build_apk.py --runtime <runtime-dir>         # signed APK + jaxels-spot.json
py -3 -I jaxels-spot/tools/make_flash_zip.py                            # TWRP flash and uninstall zips
sh jaxels-spot/tools/test_installer.sh                                  # installer against fake system trees
py -3 -I jaxels-spot/tools/build_flasher.py                            # the installer page (dist/jaxels-spot-flasher.html)
```

Raise `versionCode` in `jaxels-spot/version.json` for every release; the Spot ignores releases that are not newer.
Releases must be signed with the same key as the Spot's first install; the key is kept outside this repository.

## License

No license is granted: all rights reserved. The Node.js runtime and the libraries bundled in the APK keep their own
licenses; see `THIRD_PARTY_NOTICES.txt` in each release (also inside the APK's assets).
