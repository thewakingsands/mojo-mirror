import { createHash } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const root = 'https://mojo.ffcafe.cn/api/distribution/'
const MiB = 1024 * 1024
const siteLimit = 1_000_000_000
const redirects = new Set([301, 302, 303, 307, 308])

function check(condition, message) {
  if (!condition) throw new Error(message)
}

async function resource(path, action) {
  try {
    return await action()
  } catch (error) {
    // JSON.parse can quote input; fetch puts the underlying network error in cause.
    const reason = error instanceof SyntaxError ? 'invalid JSON' : error.cause?.message || error.message
    throw new Error(`${path}: ${reason.replace(/\?[^\s]*/g, '?[redacted]')}`, { cause: error })
  }
}

function downloadUrl(value, base) {
  check(typeof value === 'string' && value && !/[\s\\#]/.test(value), 'invalid URL')
  check(base || /^https:\/\//i.test(value), 'expected absolute HTTPS')
  check(!/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(value.split('?', 1)[0]), 'invalid URL path')
  const url = URL.parse(value, base)
  check(url?.protocol === 'https:' && !url.username && !url.password, 'expected anonymous HTTPS')
  return url
}

async function download(file, target, request) {
  const signal = AbortSignal.timeout(file.sha256 ? 120_000 : 30_000)
  let url = file.url
  for (let hop = 0; ; hop++) {
    const { headers, status, body } = await request(url, {
      method: 'GET',
      headers: { 'Accept-Encoding': 'identity' },
      credentials: 'omit',
      redirect: 'manual',
      signal,
    })
    const stream = body && Readable.fromWeb(body)
    try {
      if (file.sha256 && redirects.has(status)) {
        check(hop < 5, 'too many redirects')
        url = downloadUrl(headers.get('location'), url)
        continue
      }
      check(status === 200 && stream, `HTTP ${status}`)
      // fetch decompresses encoded responses; their wire length is not the file size.
      const encoding = headers.get('content-encoding')
      const length = !encoding || encoding === 'identity' ? headers.get('content-length') : null
      if (length !== null) {
        check(/^\d+$/.test(length) && Number(length) <= file.limit, 'invalid content length')
        check(!file.size || Number(length) === file.size, 'size mismatch')
      }
      const sha256 = file.sha256 && createHash('sha256')
      const sha1 = file.sha1 && createHash('sha1')
      let bytes = 0
      await pipeline(
        stream,
        async function* (source) {
          for await (const chunk of source) {
            bytes += chunk.length
            check(bytes <= file.limit, 'size limit exceeded')
            sha256?.update(chunk)
            sha1?.update(chunk)
            yield chunk
          }
        },
        createWriteStream(target, { flags: 'wx' }),
        { signal },
      )
      check(length === null || bytes === Number(length), 'truncated response')
      check(!file.size || bytes === file.size, 'size mismatch')
      check(!sha256 || sha256.digest('hex') === file.sha256, 'SHA-256 mismatch')
      check(!sha1 || sha1.digest('hex') === file.sha1, 'SHA-1 mismatch')
      return bytes
    } finally {
      stream?.destroy()
    }
  }
}

function digest(value) {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value), 'invalid SHA-256')
  return value.toLowerCase()
}

function profiles(data, add) {
  check(Array.isArray(data?.profiles), 'invalid profile index')
  for (const profile of data.profiles) {
    check(profile?.opcodes !== undefined || profile?.memory !== undefined, 'missing component')
    for (const file of [profile.opcodes, profile.memory]) {
      if (file === undefined) continue
      const sha256 = digest(file?.sha256)
      const path = `profiles/components/${sha256}.json`
      check(file.url === root + path, 'invalid component URL')
      check(file.size <= 8 * MiB, 'invalid component size')
      add(path, file.size, sha256)
    }
  }
}

function plugins(data, add) {
  check(Array.isArray(data?.releases), 'invalid plugin catalog')
  for (const release of data.releases) {
    const sha256 = digest(release?.sha256)
    add(`plugins/packages/${sha256}.lgpkg`, release.size, sha256, { url: downloadUrl(release.downloadUrl) })
  }
}

function updates(data, add) {
  check(Array.isArray(data?.Assets), 'invalid update feed')
  for (const asset of data.Assets) {
    const name = asset?.FileName
    check(
      typeof name === 'string' && /^LookingGrass-[a-zA-Z0-9][a-zA-Z0-9.+_-]*-(full|delta)\.nupkg$/.test(name),
      'invalid update filename',
    )
    check(typeof asset.SHA1 === 'string' && /^[a-f0-9]{40}$/i.test(asset.SHA1), 'invalid SHA-1')
    add(`updates/${name}`, asset.Size, digest(asset.SHA256), { sha1: asset.SHA1.toLowerCase() })
  }
}

const indexes = [
  ['profiles/index.json', 2 * MiB, profiles],
  ['plugins/catalog.json', 8 * MiB, plugins],
  ['updates/releases.win.json', 8 * MiB, updates],
]

export async function backupDistribution(output, request = fetch) {
  const start = performance.now()
  await resource('output', async () => {
    await mkdir(output, { recursive: true })
    check((await lstat(output)).isDirectory() && !(await readdir(output)).length, 'expected an empty directory')
    await mkdir(join(output, 'api'))
  })
  const directory = join(output, 'api', 'distribution')
  const files = new Map()
  const counts = {}
  let total = 0

  function add(path, size, sha256, { url, sha1 } = {}) {
    check(Number.isSafeInteger(size) && size > 0 && size <= 256 * MiB, 'invalid file size')
    const previous = files.get(path)
    if (previous) {
      check(previous.sha256 === sha256 && previous.size === size && previous.sha1 === sha1, 'conflicting file')
      return
    }
    total += size
    check(total <= siteLimit, 'site size limit exceeded')
    files.set(path, { path, size, limit: size, sha256, sha1, url: url ?? new URL(path, root) })
  }

  async function save(file, parse, copy) {
    const { path } = file
    await resource(`api/distribution/${path}`, async () => {
      const target = join(directory, path)
      await mkdir(dirname(target), { recursive: true })
      let bytes
      if (copy) {
        check(copy.size === file.size && copy.sha1 === file.sha1, 'conflicting digest')
        await copyFile(join(directory, copy.path), target, constants.COPYFILE_EXCL)
        bytes = file.size
      } else bytes = await download(file, target, request)
      if (parse) {
        total += bytes
        check(total <= siteLimit, 'site size limit exceeded')
        const source = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(target))
        parse(JSON.parse(source), add)
      }
      const category = path.split('/', 1)[0]
      counts[category] ??= { files: 0, bytes: 0 }
      counts[category].files++
      counts[category].bytes += bytes
    })
  }

  for (const [path, limit, parse] of indexes) await save({ path, limit, url: new URL(path, root) }, parse)
  const verified = new Map()
  for (const file of files.values()) {
    await save(file, null, verified.get(file.sha256))
    verified.set(file.sha256, file)
  }
  return {
    ...counts,
    totalBytes: total,
    completedAt: new Date().toISOString(),
    elapsedMs: Math.round(performance.now() - start),
  }
}

if (import.meta.main) {
  const [flag, output, ...extra] = process.argv.slice(2)
  try {
    check(
      flag === '--output' && output && !extra.length,
      'Usage: node scripts/backup-distribution.mjs --output <empty directory>',
    )
    console.log(JSON.stringify(await backupDistribution(output)))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
