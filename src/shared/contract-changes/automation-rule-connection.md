# Automation rule connection

Adds optional `given` on an automation rule and on `inf:automation:save`: the connection reference the rule gives to the one task each run starts, or null on a save to clear it.
A save that omits `given` keeps the entry the rule already has, so a view that does not know the field never clears it.
An older home ignores a save's `given` and lists rules without it.
