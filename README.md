English | [简体中文](README.zh-CN.md)

# Public release mirror

[Build and test locally with Node.js 24](docs/backup-distribution.md). Only public release resources are mirrored. The original indexes still point to the primary site or CDN; use the mirror paths below to test the backup. Never commit generated data.

## Configure GitHub Pages

1. Protect the default branch (currently `main`), including changes to workflows. In Settings → Environments, restrict `github-pages` deployments to that branch, not tags. Update the restriction if the default branch changes. In Settings → Pages select **GitHub Actions** as the source.
2. In the organization's Pages settings [verify domain ownership](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages) with the provided DNS TXT record and keep it. Save `mojo.wakingsands.com` as the repository's custom domain **before** pointing DNS at Pages.
3. Set the DNS CNAME for `mojo` to `thewakingsands.github.io.` (no repository path). Remove conflicting records and avoid wildcards. After DNS checks and certificate issuance, enable **Enforce HTTPS**. Verify the real site before releasing a client that relies on it.

## Refresh and monitor

Run **Actions → Mirror public releases → Run workflow** on the default branch before maintenance and after emergency withdrawals. Check the deployed content, not just the run status: caching and scheduling delays can leave older data visible. Scheduled runs start at minutes 17 and 47 UTC each hour. Manual and scheduled runs share one concurrency group; an active deployment is not cancelled.

The read-only build tests the CLI, downloads into a fresh directory, verifies the indexes' references, file sizes and digests, and checks the [1 GB site limit](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits). Only a complete tree becomes a `github-pages` artifact. Only the deploy job has Pages and OIDC write permissions. Failed builds do not deploy partial data; on deployment failure verify that the last good site is still served.

Enable Actions failure notifications. Monitor the last successful **deploy**, file counts, completion time and `totalBytes` in the CLI output, and monthly bandwidth (100 GB soft limit). Investigate two missed refreshes even without a failure alert: GitHub can disable schedules after 60 days of public repository inactivity. Check the failing resource in the logs and start a fresh run once fixed.

## Roll back without the primary site

1. Set the repository Actions variable `MIRROR_PAUSED=true` to skip scheduled builds. Coordinate a halt to manual refreshes and drain pending/active runs. Leave the workflow enabled.
2. In Actions choose a known-good successful default-branch run. Check its date, commit, and unexpired `github-pages` artifact (retained for 7 days, subject to repository policy). Do not restore withdrawn files. If expired, choose another verified run.
3. [Re-run only the deploy job](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs#re-running-a-specific-job) using the icon next to **deploy**. Do not re-run all jobs or start a new build. This uses the retained artifact without fetching the primary or CDN. Complete any environment approval and check the site against that run. Once the source is healthy, refresh manually, verify and remove `MIRROR_PAUSED`.

## Verify the live site

Download the successful run's `github-pages` artifact, unzip it and extract `artifact.tar` into an empty directory. From that directory run the following in Bash with GNU coreutils and curl. This checks query-string HEAD and GET, exact index bytes, 404s (no SPA fallback), and SHA-256 against the verified snapshot, even during a primary outage. The file loop downloads all mirrored assets once. For a spot check, substitute one path per available category. Compare component and plugin hashes to `sha256` and update hashes to `Assets[].SHA256` for the matching `FileName`, ignoring hex case.

```bash
set -euo pipefail
site=https://mojo.wakingsands.com/api/distribution
cd api/distribution
probe=$(mktemp)
trap 'rm -f "$probe"' EXIT
for path in profiles/index.json plugins/catalog.json updates/releases.win.json; do
  url="$site/$path?probe=1"
  test "$(curl -sSI -o /dev/null -w '%{http_code}' "$url")" = 200
  test "$(curl -sS -o "$probe" -w '%{http_code}' "$url")" = 200
  cmp "$path" "$probe"
done
for path in missing.json profiles/staging/index.json plugins/staging/catalog.json updates/staging/releases.win.json; do
  test "$(curl -sS -o /dev/null -w '%{http_code}' "$site/$path?probe=1")" = 404
done
for path in profiles/components/*.json plugins/packages/*.lgpkg updates/*.nupkg; do
  [[ -f "$path" ]] || continue
  curl -fsS "$site/$path?probe=1" -o "$probe"
  expected=$(sha256sum < "$path")
  test "$(sha256sum < "$probe")" = "$expected"
done
```
