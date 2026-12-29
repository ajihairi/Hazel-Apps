---
description: Scaffold a new spec folder, then author SPECmd/Plan/Task.
---

Create a new spec folder and author its content: $ARGUMENTS

Steps:
1. Scaffold it in the terminal: `internify spec new $ARGUMENTS`.
2. Interview the user ONE question at a time: goal, requirements, behavior, files to reference, acceptance criteria.
3. Write `SPECmd.md` (Goal, Requirements, Behavior, Existing code references, Out of scope, Acceptance criteria); keep `status: draft`.
4. Write `Plan.md` (Files table, Steps, Verification).
5. Write `Task.md` (task table per role).
6. Confirm with the user, then start work with `/internify.work $ARGUMENTS`.
