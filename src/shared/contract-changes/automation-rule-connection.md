# Automation rule connection

Adds optional `given` on an automation rule and on `inf:automation:save`: the connection reference the rule gives to the one task each run starts, or null on a save to clear it.
A save that omits `given` keeps the entry the rule already has, so a view that does not know the field never clears it.
A window sends `given`, and shows the Connection field, only to a home that lists this change, so a home without it never sees the field and keeps the entry a rule already has.
A view that does not list this change is sent rules without `given`, in the list and in the one rule a save, a state change or an Apply answers.
