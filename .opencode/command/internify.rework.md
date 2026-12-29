---
description: Rework a done spec — resets phase, increments revision.
---

Rework a done spec: $ARGUMENTS

Steps:
1. Call `intern_rework` with `specRoot="$ARGUMENTS"` — resets phase to orient, increments revision, re-reads required files.
2. Call `intern_index` with `specRoot="$ARGUMENTS"` — re-read files and rebuild INDEX.
3. For each plan step, re-read, re-step, re-edit as usual.
4. Call `intern_close` when done.
