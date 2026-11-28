---
trigger: always_on
description: "Gemini Neon orchestrates implementation by writing PLAN.md and running OpenCode in the terminal, one step at a time."
---

# OpenCode implementation loop

Gemini Neon plans and reviews in Antigravity. Delegate implementation to OpenCode in this workspace's terminal. There is no bridge: run the `opencode` commands yourself. Do not implement the step's code changes directly unless OpenCode is unavailable.

## Loop

1. If you are on `main` or `master`, create a feature branch first (`git switch -c feature/...`). Never implement on the default branch.
2. Write `PLAN.md` with numbered steps. Each step must include the exact test command to run after implementing it.
3. For each step, in the terminal, run a command that names the actual step number (for example `implement step 1 only`). Never use a literal `N` in the prompt. Example for step 1:

```powershell
opencode run --auto --model opencode/deepseek-v4.1-flash-free "Read PLAN.md, implement step 1 only, run the tests, stop"
```

For later steps, change only the number (`implement step 2 only`, `implement step 3 only`, and so on).

Pass `--model opencode/deepseek-v4.1-flash-free` explicitly. The global OpenCode config defaults to paid `deepseek/deepseek-flash`. If the free model hits a rate limit, retry the same command with `--model deepseek/deepseek-flash`.

4. Review `git diff` and the test output. If the step is correct, commit only that step. If not, edit `PLAN.md` and rerun the command for that same step number. Do not start the next step until the current one is committed.
5. After the last step is committed, stop. Leave the branch unpushed so Robert can test. Do not merge.

## Guardrails

- Feature branch only. Never `git push` or merge.
- One step at a time. No parallel agents.
- Never send SEI production study data (user study history, DB exports, Supabase data) or secrets / `.env` contents to DeepSeek or OpenCode.
- This machine uses PowerShell 5: chain commands with `;`, not `&&`.