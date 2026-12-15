# Testing Axel

Axel has run for weeks on one Echo Spot. What it needs now is other Spots: other firmware, other rooms, other
Wi-Fi, other habits. If you have a first-generation Echo Spot (2017, round screen), you can help.

## Before you start

Unlocking erases Alexa and can brick the Spot if the power drops or a step goes wrong. Keep it plugged in. If you
already run LineageOS 18.1 on it, you skip the risky part: flashing Axel is a normal TWRP install, and
`jaxels-spot-uninstall.zip` takes it off again.

Install with [the installer page or by hand](jaxels-spot/INSTALL.md).

## What helps most

1. **Install from a stock Spot with the installer page.** The page knows one firmware build where the unlock works.
   Every other build it has to call unknown. If yours worked, say so in an "It works on my Spot" issue with the
   build it showed.
2. **Live with it for a week.** Alarms that must ring, timers while cooking, the night clock, music. Restarts,
   freezes and anything that goes quiet when it shouldn't are what we can't find on one desk.
3. **Talk to it while music plays** (0.5.11 or newer). Echo cancellation is new: does it still hear you at your
   usual volume, from across the room?
4. **Play from your phone over Bluetooth** (0.5.11 or newer). Say "pair my phone", pick Axel in your phone's
   Bluetooth list, play something. Does it connect, does the song show, does the music turn down when you talk?

## Telling us

On a phone paired with the Spot, open Settings, **Report a problem**, and write a report. It lists the versions, how
the Spot last started, what's turned on, the last test and recent errors. It leaves out addresses, links, keys and
the names you typed into settings, and Axel sends none of it. You read it, copy it, and paste it into
[a new issue](https://github.com/jaxels1/axel-spot/issues/new/choose).

When things work, say that too. "A week, no problems" is the report we have the fewest of.
