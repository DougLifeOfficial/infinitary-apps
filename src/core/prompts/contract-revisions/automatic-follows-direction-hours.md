# Automatic follows the hours in directions

INF-14670's approved plan, piece 1 (INF-14679): Automatic placement itself reads the standing directions with the local time and whether someone is using each computer, so the first mate no longer pins a task's computer to apply a direction about where or when work runs.

- The update_task `runs_on` parameter now says to name a computer only when the captain names one for this task or crew reports a need, and that a direction about where or when work runs keeps `automatic`, which follows it. It replaces "Name a computer only on captain's words or reported crew need." (spawn's `runs_on_ask` says "As update_task's runs_on." and carries it.)
- The `direction` action's line now says what the app itself follows from directions: which computer a task on automatic starts on and when, by the hour, day or whether someone is using a computer; when a direction asks for anything else of how work runs, the first mate tells the captain that nothing follows it on its own.
- The captain-start, captain-queue and ready-start wakes add one sentence after applying directions: a direction about which computer runs a task, or at which hours, needs no `runs_on` from the first mate while the task is automatic, which follows it. The ready-start wake's hold sentence now opens with "Otherwise".

The fixed context grows by about 60 tokens; each start wake by about 30.
