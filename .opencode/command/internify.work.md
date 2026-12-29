---
description: Start a harnessed work task from a spec folder.
---

Work on the spec folder: $ARGUMENTS

Steps:
1. If the spec folder does not exist yet, scaffold it first: call `intern_spec` with `name="$ARGUMENTS"`. If it already exists, skip this.
2. Call `intern_index` with `specRoot="$ARGUMENTS"`.
3. For every required read listed by the harness, use the `read` tool. Required reads MUST be read with `read` — `intern_context` does NOT satisfy Gate 1. Use `intern_context` only for extra, non-required slices.
4. For each plan step in the task's LEDGER (call `intern_status` to see it), in order:
   a. Call `intern_step` with the step id and its anchor (recorded in LEDGER.md).
   b. Edit only files in Scope.
   c. Call `intern_evidence` with claim + proof + result.
5. When all steps pass, call `intern_close`.
