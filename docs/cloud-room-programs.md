# Weekly room schedules (cloud)

Open a heating room's controls, then **Tado° Manager schedule**. Choose the days, start and end times,
and a setpoint. For a fixed setpoint leave the optional margin blank. With 20.5 °C and a 0.5 °C margin,
heating starts at 20 °C, drops to the safety setpoint (or turns off if configured) at 21 °C, and retains
its current phase between those limits. Time is taken from the home when available; the editor displays
the time zone it uses. An overnight slot starts on the selected day. Slots must not overlap.

This controls classic and tado° X **through the cloud**. It does not edit the native tado° schedule.
The app sends expiring commands while it is running; outside scheduled slots, tado° takes over.
A slot starts on the next background check (normally within a minute); unavailable data, connectivity
or exhausted quota can delay or prevent it. The regular quota reserve is still protected. An existing
manual overlay is left alone. Selecting a manual command in the app pauses that room's current slot.
If the schedule is disabled, an already-issued command can remain until its timer expires (no later than
its original slot end or 90 minutes from the command). Continuous ranges and scheduled slots are separate,
mutually exclusive modes for a given room. The local HomeKit programme copy is unchanged.
