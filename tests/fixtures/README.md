# Synthetic SQLite migration fixtures

The four databases in original-v1 were generated with the original 1.1 runtime using synthetic players and commands. The manifest records each database's state and SHA-256 checksum.

The ten databases in invalid-original-v1 each contain one deliberate fault. Their manifest records the expected rows and schema for testing that a failed start leaves the database intact.

Tests copy the fixtures to test-results before writing to them. Preserve the original database bytes so the tests cover the original save format.
