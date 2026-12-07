# Changelog

## 0.1.0 - 2026-12-07

- Capture the effective system prompt on the first request of each pi session.
- Add `/prompt-doctor` with a compact health report and `/prompt-doctor capture` for a manual
  snapshot.
- Keep captures private (`0700`/`0600`) and bounded: 20 files, at most 1,000,000 prompt
  characters each.
