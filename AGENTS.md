# Repository instructions

## Profile activity

- Never commit private config, receipts, credentials, raw App Server responses, or absolute local paths.
- Use the installed, digest-verified runtime for App Server collection and publication; do not interpret raw responses in a model prompt.
- Run `node --test tests/profile-activity/*.test.mjs` after changing profile activity code.
- The installed publisher may update only `metrics/codex-activity.json`, `assets/codex-activity.svg`, `assets/codex-activity-ko.svg`, `metrics/agent-workflow.json`, the six `assets/agent-workflow-*.svg` files, and the text between `<!-- agent-workflow:<name>:start -->` and `<!-- agent-workflow:<name>:end -->` markers in `README.md`. Automated runs must not edit anything else in README or any source file.
- Device collectors push only numbers-only daily summaries under their own `devices/<slot>/` path in the private data repository. Never publish device slots, session IDs, paths, prompts or repository names.
- Publish only a complete, schema-validated 30-day account token response. The App Server omits idle days: fill a missing day with zero only when a later day is already reported, never the newest day, and refuse a response that starts inside the window. Preserve the existing public files when collection or validation fails; a failed agent workflow build leaves its section unchanged while the Codex files still publish.
