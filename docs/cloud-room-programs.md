# Weekly room schedules (cloud)

Open a heating room's controls, then **Schedule**. Add a slot and choose the days, start and end times,
and a setpoint. A new slot starts with the margin
set on the room's card; for a fixed setpoint, clear it. With 20.5 °C and a 0.5 °C margin,
heating starts at 20 °C, drops to the safety setpoint (or turns off if configured) at 21 °C, and retains
its current phase between those limits. Time is taken from the home when available; the editor displays
the time zone it uses. An overnight slot starts on the selected day; 00:00 to 00:00 is the whole day. Slots must not
overlap and last at least five minutes.

The same window draws the slots, as they are edited, over the tado° programme (dashed), day by day, and lists what applies
when. Reading the tado° programme
takes two requests, kept for five minutes; on tado° X, or if it cannot be read, the slots are shown alone.

This controls classic and tado° X **through the cloud**. It does not edit the native tado° schedule.
The app sends expiring commands while it is running; outside scheduled slots, tado° takes over.
A slot starts on the next background check (normally within a minute); unavailable data, connectivity
or exhausted quota can delay or prevent it. The regular quota reserve is still protected.

A temperature chosen on the room's card, fixed or kept within its margin, goes before the schedule for the duration set
with it: the slot due at that time then applies. "Until the next block" means the next change of this schedule, not of
the tado° one (24 hours at most for a fixed temperature, which is a tado° timer). With no limit, the schedule stays
paused until **Resume the schedule** in this window, which also ends a limited temperature early. A command made in the
tado° app or on the thermostat counts the same. When one is in force, saving the schedule asks whether to wait for its
end or apply the schedule now. **Back to the cloud schedule** ends any
temperature set by hand and deletes this schedule with all its slots, after a confirmation. The window says whether the slot in force
is really applied, and why not. A slot that could not start is tried again within five minutes. Removing or shortening
the slot in force acts at once; if that request fails, its command expires at its original slot end, 90 minutes after it
was sent at most. The app keeps track of its own timed commands across restarts (`cloud-leases.json`).
The local HomeKit programme copy is unchanged.

**Export** writes the slots shown in the window, saved or not, to a JSON file of your choice: days (0 is Sunday), start and
end, setpoint and margin, and the time zone they were written in. It names neither the home, the room nor the account.
**Import** replaces the slots shown in the window with those of a file, after checking it whole; they apply only once
saved, with the usual confirmation. Times are clock times, taken as they are in the home that imports them.
