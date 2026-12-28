# Reverse QR scanning

- Adds a play-time Normal/Reverse toggle. The first successful scan locks the question's mode; mixed modes are rejected without changing scores.
- Reverse scans cumulatively exclude scanned players and split the existing question pool equally among all other active players/teams. Zero-recipient scans roll back without consuming idempotency keys.
- Adds `game_scans.scan_mode` and the mutable `question_exclusions` table through the fresh schema and idempotent upgrade `202612280824-reverse-scan.sql`.
- Adds mode-aware state, host-only exclusion details, recipient/exclusion panels, scan feedback, and `exclusion.remove` corrections. Undo and individual removal recalculate shares; removing the last exclusion clears the question's recipients.
- Adds unit, UI, real PostgreSQL, migration, and runtime-privilege coverage.
