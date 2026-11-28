---
trigger: always_on
description: "Gemini Neon orchestrates implementation by writing PLAN.md and running OpenCode in the terminal, one step at a time."
---

# OpenCode implementation loop

Gemini Neon plans and reviews in Antigravity. Delegate implementation to OpenCode in this workspace's terminal. There is no bridge: run the `opencode` commands yourself. Do not implement the step's code changes directly unless OpenCode is unavailable.

## Loop

1. If you are on `main` or `master`, create a feature branch first (`git switch -c feature/...`). Never implement on the default branch.
2. Write `PLAN.md` with numbered steps. Each step must include the exact test command to run after implementing it.
3. For each step, in the terminal, run (change `N` to the step number):

```powershell
opencode run --auto --model opencode/deepseek-v4.1-flash-free "Read PLAN.md, implement step N only, run the tests, stop"
```

Pass `--model opencode/deepseek-v4.1-flash-free` explicitly. The global OpenCode config defaults to paid `deepseek/deepseek-flash`. If the free model hits a rate limit, retry the same command with `--model deepseek/deepseek-flash`.

4. Review `git diff` and the test output. If the step is correct, commit only that step. If not, edit `PLAN.md` and rerun step 3 for the same N. Do not start the next step until the current one is committed.
5. After the last step is committed, stop. Leave the branch unpushed so Robert can test. Do not merge.

## Guardrails

- Feature branch only. Never `git push` or merge.
- One step at a time. No parallel agents.
- Never send SEI production study data (user study history, DB exports, Supabase data) or secrets / `.env` contents to DeepSeek or OpenCode.
- This machine uses PowerShell 5: chain commands with `;`, not `&&`.