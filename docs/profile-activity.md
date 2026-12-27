# Codex account activity

The dashboard is generated from the official Codex App Server `account/usage/read` response. It publishes only five validated account token summaries and an exact 30-day daily token series:

- lifetime tokens
- peak daily tokens
- longest running turn
- current streak
- longest streak

The runtime discards the raw response after reducing it to the strict public schema. It never publishes account details, credentials, paths, tasks, threads, prompts, responses, plugin or skill names, local logs, or device identifiers.

## Runtime

The source runtime is installed as a content-addressed copy from an exact Git commit. Every execution verifies the runtime manifest, installed config, installation receipt, repository remote, Git hooks, and publication allowlist before changing public files.

```sh
node scripts/profile-activity/install-local.mjs --plan
node scripts/profile-activity/install-local.mjs --apply --config /private/path/config.json --source-commit <full-commit-sha>
node scripts/profile-activity/install-local.mjs --schedule --config /private/state/installed-config.json
node /private/runtime/execution.mjs run --receipt /private/state/installation-receipt.json
```

Private paths above are examples only and must not be committed. The installed config and receipt remain outside the repository.

## Schedule and publication

| Time (KST) | Device | Job |
|---|---|---|
| 08:00 | MacBook and Mac mini | Agent workflow collector reads local Codex and Claude Code logs and pushes numbers-only daily summaries to the private data repository |
| 09:15 | MacBook | Publisher reads the Codex account usage, merges the device summaries, renders, and publishes |

Both jobs start again every hour until 23:00 or 23:15 and stop at once when the day is already done, so a laptop that slept through the planned time catches up after it wakes:

- The collector is done when it has uploaded. The publisher is done when the section is built and every expected device has reported yesterday; until then it publishes what it has and improves it on the next run.
- The publisher repeats only failures that happened before anything could be published (`isRetryable` in `execution.mjs`). A failure after the candidate commit, a changed hook or remote, and any unknown failure wait for the next day.
- When a second day in a row ends without a good run, the device shows one macOS notification a day. The dates are kept in `daily-run.json` in the state directory.

The scheduler invokes the receipt-pinned installed runtime. The runtime queries the App Server, builds a complete schema-valid 30-day series, and publishes only:

- `metrics/codex-activity.json`, `assets/codex-activity.svg`, `assets/codex-activity-ko.svg`
- `metrics/agent-workflow.json` and the six `assets/agent-workflow-*.svg` section images
- the text inside the `agent-workflow` marker blocks in `README.md`; any change outside the markers is refused

The App Server omits days without usage. A missing day is published as zero only when a later day is already reported. A missing newest day may only be late, so the Codex window ends at the newest reported day instead. The agent workflow window always ends yesterday, so days without Codex do not hold it back. A response that starts inside the window is refused as truncated.

Each log line carries the run time. A failure also carries a fixed `reason` code (for example `usage-days-incomplete`); the error text itself is never logged.

The agent workflow part is optional (`workflow` in the installed config). If the data repository cannot be read or holds no summaries, that section stays unchanged and the Codex files still publish; the reason is written to `workflow-status.json` in the state directory.

Each publication attempt fetches the newest `origin/main`, uses an isolated candidate worktree, verifies hooks and staged paths, and never force-pushes. Collection or validation failure leaves the existing public files unchanged. `published` and `no-op` are success, while `skipped-lock` is a safe concurrent-run skip.

## Device collector

```sh
node scripts/profile-activity/install-collector.mjs --config /private/path/device-config.json --runtime-root /private/runtime/collector --source-commit <full-commit-sha>
```

The installer copies the runtime from the exact commit, stores the device config and a private HMAC key in the state directory, and registers the 08:00 LaunchAgent. The collector stops when more than `maxUnknownRatio` of the log records have an unknown type. After checking a new record type, add it to `KNOWN_TYPES` and bump `PARSER_VERSION`, which rebuilds only the parse cache. Bump `RULES_VERSION` only when the metric rules change: it collects the whole 30 days again and lowers days whose logs are already gone.

A closed task whose check result cannot be read is a collector fault, not a value. The collector uploads the other days, withholds that day, and exits with status 1; the next run collects again from the withheld day. The dashboard shows partial data until every expected device has reported every day of the window.

The installer creates a random HMAC key when none exists. An issue closed on two devices is counted once only when both devices hold the same key, so copy the key file privately to the second device before installing there. Never print it or commit it. Changing a key changes every hash, so collect the whole window again on that device.

Merged agent PRs are counted by the publisher alone, through `gh`: the user's own merged PRs in the window whose body carries the credit line an agent writes. Company repositories are included in the count; no repository name, PR number or body text is stored or published. If the list cannot be read completely the section is not rebuilt.

Each device has its own `deviceSlot`; the publisher lists the slots it expects in `workflow.expectedDevices`.

## Recovery

Do not retry a failed state-changing run by hand without direct user approval; the hourly schedule repeats only the failures listed above. Pause the scheduler before replacing or removing the installed runtime. Never delete credentials or source account data as part of recovery.
