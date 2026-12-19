[English](README.md) | 简体中文

# 公开 release 备站

[使用 Node.js 24 在本地构建和测试](docs/backup-distribution.zh-CN.md)。仅镜像公开 release 资源。索引保持原始字节，其中的地址仍指向主站或 CDN；验证备站时使用下方静态路径。不要把生成的数据提交到 Git。

## 配置 GitHub Pages

1. 保护默认分支（当前为 `main`），包括工作流变更。在 Settings → Environments 将 `github-pages` 的部署来源限制为该分支，不允许标签；默认分支改名时同步调整。在 Settings → Pages 中选择 **GitHub Actions** 作为来源。
2. 在组织的 Pages 设置中按提示添加并保留 DNS TXT 记录，[验证域名归属](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages)。先在仓库 Pages 设置中保存自定义域名 `mojo.wakingsands.com`，再将 DNS 指向 Pages。
3. 将 `mojo` 的 CNAME 指向 `thewakingsands.github.io.`（不带仓库路径），移除冲突记录，不用通配符。DNS 检查通过并签发证书后启用 **Enforce HTTPS**。先验证真实站点，再发布依赖备站的客户端。

## 刷新与监控

主站维护前、紧急撤回后，在 **Actions → Mirror public releases → Run workflow** 选择默认分支手动刷新。检查实际可见内容，不能仅凭运行状态判断撤回生效：缓存和调度可能延迟。定时任务在每小时第 17、47 分钟（UTC）触发，与手动任务共用一个并发组，不取消正在进行的部署。

只读构建任务先测试 CLI，再将文件下载到新目录，检查索引引用、文件大小、摘要和 [1 GB 站点容量限制](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)。只有完整的静态树会上传为 `github-pages` 产物。仅部署任务有 Pages 和 OIDC 写权限。构建失败不会发布残缺数据；部署失败时确认线上仍可读取上一成功版本。

开启 Actions 失败通知。监控上次 **deploy** 成功时间、CLI 输出中的文件统计、完成时间和站点大小（`totalBytes`），以及每月带宽（软限制 100 GB）。连续两次未刷新时，即使没有失败通知也应检查：公开仓库连续 60 天无活动时 GitHub 可能停用定时任务。根据日志定位失败资源，修复后重新构建。

## 不依赖主站回滚

1. 在仓库 Actions 变量中设置 `MIRROR_PAUSED=true`，暂停定时构建。协调停止手动刷新，等已排队及运行中的任务结束。不要禁用工作流。
2. 在 Actions 中选择默认分支上已确认可用的成功运行。核对日期、提交及 `github-pages` 产物有效期（保留 7 天，受仓库策略限制）。不要恢复已撤回的文件。产物过期则改选其他已验证的运行。
3. 使用 **deploy** 右侧的图标[只重跑部署任务](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs#re-running-a-specific-job)，不要重跑全部任务或重新构建。该操作复用原产物，无需访问主站或 CDN。完成必要的环境审批，并用该次产物核对站点。源站恢复后手动刷新，验证通过再删除 `MIRROR_PAUSED`。

## 验证真实站点

下载对应成功运行的 `github-pages` 产物，解压 ZIP，再将 `artifact.tar` 解包到空目录。在该目录用 Bash、GNU coreutils 和 curl 执行以下命令。即使主站停机也能检查带查询串的 HEAD 和 GET、索引原始字节、404（不能回退到单页应用）及文件相对已校验快照的 SHA-256。文件循环会下载全部制品一次；抽检时可替换成每个非空类别的一条实际路径。组件和插件摘要应与索引的 `sha256` 一致，更新包则按 `FileName` 对照 `Assets[].SHA256`，忽略十六进制大小写。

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
