[English](backup-distribution.md) | 简体中文

# 备份正式通道公开数据

在仓库根目录用 Node.js 24 执行以下命令，将快照写入新目录或空目录。无需登录凭据。

```sh
node scripts/backup-distribution.mjs --output ./release-backup
```

命令将原始索引及其引用的文件写入 `release-backup/api/distribution/`：

- `profiles/index.json` 和 `profiles/components/{sha256}.json`
- `plugins/catalog.json` 和 `plugins/packages/{sha256}.lgpkg`
- `updates/releases.win.json` 和 `updates/{FileName}`（Full 和 Delta 更新包）

成功时，标准输出的 JSON 报告包含各类文件数 `files`、字节数 `bytes`、总字节数 `totalBytes`、完成时间 `completedAt` 和耗时 `elapsedMs`。失败时，标准错误输出标明资源和原因，命令以非零状态退出，目录中可能残留不完整的文件。保留上一份快照，下次使用新目录。

运行离线测试：

```sh
node --test scripts/backup-distribution.test.mjs
```
