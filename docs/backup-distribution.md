English | [简体中文](backup-distribution.zh-CN.md)

# Back up the public release

From the repository root, use Node.js 24 to build a snapshot in a new or empty directory. No credentials are needed.

```sh
node scripts/backup-distribution.mjs --output ./release-backup
```

The command writes the original indexes and their referenced files under `release-backup/api/distribution/`:

- `profiles/index.json` and `profiles/components/{sha256}.json`
- `plugins/catalog.json` and `plugins/packages/{sha256}.lgpkg`
- `updates/releases.win.json` and `updates/{FileName}` (Full and Delta packages)

On success, stdout contains a JSON report with `files` and `bytes` for each category, `totalBytes`, `completedAt` and `elapsedMs`. On failure, stderr identifies the resource and reason. The command exits nonzero and may leave partial files. Keep the previous snapshot and use a fresh directory for the next run.

Run the offline tests with:

```sh
node --test scripts/backup-distribution.test.mjs
```
