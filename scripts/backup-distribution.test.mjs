import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'
import { backupDistribution } from './backup-distribution.mjs'

const root = 'https://mojo.ffcafe.cn/api/distribution/'
const index = `${root}profiles/index.json`
const catalog = `${root}plugins/catalog.json`
const feed = `${root}updates/releases.win.json`
const cdn = 'https://cdn.example.test/2026/12/addon.lgpkg?signature=secret'
const digest = (body, algorithm = 'sha256') => createHash(algorithm).update(body).digest('hex')
const json = (data) => Buffer.from(` \n${JSON.stringify(data, null, 2)}\r\n`)
const redirect = (location) => ({ status: 302, headers: { location, 'set-cookie': 'token=secret' } })
const published = (output, path) => join(output, 'api', 'distribution', path)

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'distribution-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

function snapshot() {
  const routes = {}
  const expected = {}
  function publish(path, body, url = root + path) {
    expected[path] = body
    routes[url] = { body }
  }
  function component(layout, data) {
    const body = json({ schemaVersion: 1, ...data })
    const sha256 = digest(body)
    const path = `profiles/components/${sha256}.json`
    publish(path, body)
    return { url: root + path, revision: 1, layout, size: body.length, sha256 }
  }
  const opcodes = component('elpis-network-7.57', { table: {} })
  const memory = component('elpis-memory-7.57', { signatures: {} })
  const profile = {
    schemaVersion: 1,
    id: 'example',
    revision: 3,
    target: { version: '2026.10.20.0000.0000', lang: ['chs'] },
    opcodes,
    memory,
  }
  const profiles = [profile, { ...profile, id: 'second', target: { ...profile.target, lang: ['ja', 'en'] } }]
  publish('profiles/index.json', json({ schemaVersion: 1, profiles }))

  const pkg = Buffer.from([0, 76, 71, 255, 0, 128])
  const manifest = {
    schemaVersion: 1,
    id: 'sample.plugin',
    name: '示例',
    version: '1.0.0',
    apiVersion: '^1.0.0',
    category: 'feature',
    entry: { kind: 'worker', path: 'backend/index.mjs' },
    capabilities: [],
    networkOrigins: [],
  }
  const release = {
    pluginId: manifest.id,
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    downloadUrl: cdn,
    sha256: digest(pkg),
    size: pkg.length,
    signer: 'e'.repeat(64),
    changelog: '发布说明',
    manifest,
  }
  const recommendations = [{ pluginId: manifest.id, preselected: true, home: true }]
  publish('plugins/catalog.json', json({ schemaVersion: 1, releases: [release], recommendations }))
  publish(`plugins/packages/${release.sha256}.lgpkg`, pkg, cdn)
  routes[cdn].headers = { 'content-encoding': 'aws-chunked', 'content-length': String(pkg.length) }

  const Assets = ['Full', 'Delta'].map((Type) => {
    const body = Buffer.from(`PK\x03\x04\x00${Type}`)
    const FileName = `LookingGrass-1.2.3-${Type.toLowerCase()}.nupkg`
    const path = `updates/${FileName}`
    const location = `https://objects.example.test/${FileName}?ticket=secret`
    routes[root + path] = redirect(location)
    publish(path, body, location)
    return {
      Type,
      FileName,
      Version: '1.2.3',
      PackageId: 'LookingGrass',
      Size: body.length,
      SHA1: digest(body, 'sha1').toUpperCase(),
      SHA256: digest(body).toUpperCase(),
      NotesMarkdown: '发布说明',
    }
  })
  publish('updates/releases.win.json', json({ Assets }))
  return { routes, expected, opcodes, memory, release, Assets }
}

function respond(url, response) {
  return (routes) => {
    routes[url] = response
  }
}

function change(routes, url, edit) {
  const data = JSON.parse(routes[url].body)
  edit(data)
  routes[url].body = json(data)
}

function transport(routes, calls = []) {
  return async (url, init) => {
    calls.push(url.href)
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
    assert.deepEqual(init.headers, { 'Accept-Encoding': 'identity' })
    const route = routes[url.href]
    assert.ok(route, `Unexpected GET ${url.href}`)
    return new Response(route.body, route)
  }
}

function cli(routes, output) {
  const encoded = Object.fromEntries(
    Object.entries(routes).map(([url, route]) => [url, { ...route, body: route.body?.toString('base64') }]),
  )
  return spawnSync(
    process.execPath,
    ['--import', './backup-distribution.fixture.mjs', 'backup-distribution.mjs', '--output', output],
    {
      cwd: import.meta.dirname,
      env: { ...process.env, BACKUP_TEST_ROUTES: JSON.stringify(encoded) },
      encoding: 'utf8',
      timeout: 5000,
    },
  )
}

test('anonymous release GETs preserve every index byte, shared components, recommendations, Full and Delta', async (t) => {
  const output = await temporary(t)
  const { routes, expected } = snapshot()
  const calls = []
  const summary = await backupDistribution(output, transport(routes, calls))
  assert.deepEqual(calls.sort(), Object.keys(routes).sort())
  const entries = await readdir(output, { recursive: true, withFileTypes: true })
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
  const publishedFiles = Object.keys(expected).map((path) => published(output, path))
  assert.deepEqual(files.sort(), publishedFiles.sort())
  for (const [path, body] of Object.entries(expected)) assert.deepEqual(await readFile(published(output, path)), body)
  assert.equal(summary.profiles.files, 3)
  assert.equal(summary.plugins.files, 2)
  assert.equal(summary.updates.files, 3)
  assert.equal(
    summary.totalBytes,
    Object.values(expected).reduce((bytes, body) => bytes + body.length, 0),
  )
})

test('CLI publishes independent trees; empty releases withdraw files without modifying the last backup', async (t) => {
  const base = await temporary(t)
  const first = join(base, 'first')
  const second = join(base, 'second')
  const { routes, expected } = snapshot()
  const empty = {
    [index]: { body: json({ schemaVersion: 1, profiles: [] }) },
    [catalog]: { body: json({ schemaVersion: 1, releases: [], recommendations: [] }) },
    [feed]: { body: json({ Assets: [] }) },
  }
  const success = cli(routes, first)
  assert.equal(success.status, 0, success.stderr)
  assert.equal(JSON.parse(success.stdout).plugins.files, 2)
  assert.doesNotMatch(success.stdout, /secret/)
  assert.equal(cli(empty, first).status, 1)
  assert.equal(cli(empty, second).status, 0)
  for (const [path, body] of Object.entries(expected)) assert.deepEqual(await readFile(published(first, path)), body)
  const tree = await readdir(second, { recursive: true })
  const indexes = Object.keys(empty).map((key) => `api/distribution/${key.slice(root.length)}`.replaceAll('/', sep))
  assert.deepEqual(tree.filter((file) => file.endsWith('.json')).sort(), indexes.sort())
  assert(!tree.some((file) => /\.(nupkg|lgpkg)$/.test(file)))
})

test('distinct update paths sharing a digest both get verified bytes from a single download', async (t) => {
  const output = await temporary(t)
  const { routes, Assets } = snapshot()
  const renamed = { ...Assets[0], Version: '2.0.0', FileName: 'LookingGrass-2.0.0-full.nupkg' }
  change(routes, feed, (data) => data.Assets.push(renamed))
  const calls = []
  await backupDistribution(output, transport(routes, calls))
  assert.deepEqual(calls.sort(), Object.keys(routes).sort())
  const bytes = await readFile(published(output, `updates/${renamed.FileName}`))
  assert.equal(digest(bytes).toUpperCase(), renamed.SHA256)
})

test('new index metadata, layouts, languages, categories and CDN paths are mirrored verbatim', async (t) => {
  const output = await temporary(t)
  const { routes, release } = snapshot()
  const next = 'https://objects.example.test/staging/releases/plugin.lgpkg?ticket=secret'
  routes[next] = routes[cdn]
  delete routes[cdn]
  change(routes, index, (data) => {
    data.schemaVersion = 2
    data.extra = { generated: true }
    const profile = data.profiles[0]
    profile.target.lang = ['es']
    profile.target.region = 'new'
    profile.opcodes.layout = 'future-network'
    profile.memory.layout = 'future-memory'
    profile.memory.extra = 1
  })
  change(routes, catalog, (data) => {
    const entry = data.releases[0]
    entry.downloadUrl = next
    entry.manifest.category = 'future'
    entry.manifest.entry.kind = 'new-runtime'
    data.recommendations.push({ pluginId: 'new.plugin', extra: true })
  })
  change(routes, feed, (data) => {
    data.Assets[0].Notes = { extra: true }
    delete data.Assets[0].Version
  })
  const result = cli(routes, output)
  assert.equal(result.status, 0, result.stderr)
  for (const url of [index, catalog, feed]) {
    assert.deepEqual(await readFile(published(output, url.slice(root.length))), routes[url].body)
  }
  assert.deepEqual(await readFile(published(output, `plugins/packages/${release.sha256}.lgpkg`)), routes[next].body)
})

test('CLI reports the resource and failure without disclosing signed queries or JSON fragments', async (t) => {
  const base = await temporary(t)
  const cases = [
    [respond(feed, { status: 404 }), /updates\/releases.win.json: HTTP 404/],
    [respond(catalog, { body: Buffer.from('{bad secret') }), /plugins\/catalog.json: invalid JSON/],
    [respond(cdn, { status: 404 }), /plugins\/packages\/.*HTTP 404/],
    [respond(cdn, { body: Buffer.alloc(1) }), /plugins\/packages\/.*size mismatch/],
    [respond(cdn, { body: Buffer.alloc(6) }), /plugins\/packages\/.*SHA-256 mismatch/],
    [(r) => change(r, feed, (f) => Object.assign(f.Assets[1], { SHA1: '0'.repeat(40) })), /delta.*SHA-1 mismatch/],
    [(r) => change(r, feed, (f) => Object.assign(f.Assets[0], { FileName: '../secret.nupkg' })), /updates\/.*filename/],
    [respond(cdn, redirect('http://other.example.test/?token=secret')), /plugins\/packages\/.*HTTPS/],
    [respond(cdn, { error: 'connect ECONNRESET' }), /plugins\/packages\/.*connect ECONNRESET/],
    [respond(cdn, redirect(cdn)), /plugins\/packages\/.*too many redirects/],
    [respond(cdn, { status: 302 }), /plugins\/packages\/.*invalid URL/],
  ]
  for (const [i, [edit, message]] of cases.entries()) {
    const { routes } = snapshot()
    edit(routes)
    const result = cli(routes, join(base, String(i)))
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, message)
    assert.doesNotMatch(result.stderr, /secret/)
  }
  const file = join(base, 'not-a-directory')
  await writeFile(file, 'previous')
  const result = cli({}, file)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /output: (EEXIST|ENOTDIR|EPERM)/)
  assert.equal(await readFile(file, 'utf8'), 'previous')
})

test('rejects insecure or malformed download URLs before dispatch, including subsequent hops', async (t) => {
  const directory = await temporary(t)
  const destinations = [
    'http://cdn.example.test/asset',
    'https://user:secret@cdn.example.test/',
    'https://cdn.example.test/public/../private',
    'https://cdn.example.test/public/%2e%2e/private',
    'https://cdn.example.test/bad\\path',
    'https://cdn.example.test/file#fragment',
  ]
  for (const [i, url] of destinations.entries()) {
    for (const redirecting of [false, true]) {
      const { routes } = snapshot()
      const calls = []
      if (redirecting) {
        routes[cdn] = redirect('/next')
        routes[new URL('/next', cdn).href] = redirect(url)
      } else change(routes, catalog, (c) => Object.assign(c.releases[0], { downloadUrl: url }))
      const output = join(directory, `${i}-${redirecting}`)
      await assert.rejects(backupDistribution(output, transport(routes, calls)), /plugins\/.*(URL|HTTPS)/)
      assert(!calls.includes(new URL(url).href), url)
    }
  }
})

test('rejects unsafe update names without following any object references', async (t) => {
  const base = await temporary(t)
  const names = [
    '../escape.nupkg',
    'LookingGrass-..\\other-full.nupkg',
    'LookingGrass-1/../../other-full.nupkg',
    'LookingGrass-%2f-full.nupkg',
    'LookingGrass-1-full.nupkg?token=secret',
    'LookingGrass-1-full.nupkg:stream',
    'LookingGrass-1-full.exe',
  ]
  for (const [i, FileName] of names.entries()) {
    const { routes } = snapshot()
    change(routes, feed, (data) => Object.assign(data.Assets[0], { FileName }))
    const calls = []
    await assert.rejects(backupDistribution(join(base, String(i)), transport(routes, calls)), /invalid update filename/)
    assert.deepEqual(calls, [index, catalog, feed])
  }
})

test('rejects missing collections, conflicting references, bad sizes, digests and truncated transfers', async (t) => {
  const base = await temporary(t)
  const cases = [
    [respond(index, { status: 401 }), /HTTP 401/],
    [respond(feed, redirect(cdn)), /HTTP 302/],
    [respond(index, { body: json({}) }), /invalid profile index/],
    [respond(catalog, { body: json({ releases: {} }) }), /invalid plugin catalog/],
    [respond(feed, { body: json({ Assets: null }) }), /invalid update feed/],
    [respond(feed, { body: Buffer.from('{"Assets":[],"notes":"\xff"}', 'latin1') }), /utf-8/i],
    [(r) => Object.assign(r[feed], { headers: { 'content-length': '999999999' } }), /invalid content length/],
    [(r) => change(r, index, (i) => i.profiles[1].opcodes.size++), /conflicting file/],
    [
      (r) => change(r, index, (i) => Object.assign(i.profiles[0].memory, { url: `${root}other` })),
      /invalid component URL/,
    ],
    [(r) => change(r, catalog, (c) => Object.assign(c.releases[0], { size: 2 ** 31 })), /invalid file size/],
    [(r) => change(r, catalog, (c) => Object.assign(c.releases[0], { sha256: '../addon' })), /invalid SHA-256/],
    [(r) => change(r, feed, (f) => f.Assets.push({ ...f.Assets[0], SHA256: '1'.repeat(64) })), /conflicting file/],
    [(r) => change(r, feed, (f) => Object.assign(f.Assets[0], { SHA1: 'xyz' })), /invalid SHA-1/],
    [respond(cdn, { body: Buffer.alloc(7) }), /size limit exceeded/],
    [(r) => Object.assign(r[cdn], { headers: { 'content-length': '1' } }), /size mismatch/],
    [respond(cdn, { body: Buffer.alloc(4), headers: { 'content-length': '6' } }), /truncated response/],
  ]
  for (const [i, [edit, reason]] of cases.entries()) {
    const { routes } = snapshot()
    edit(routes)
    await assert.rejects(backupDistribution(join(base, String(i)), transport(routes)), reason)
  }
})

test('a deadline spans redirects and an interrupted streaming body', async (t) => {
  const base = await temporary(t)
  const { routes } = snapshot()
  const request = transport(routes)
  const controller = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  let cancelled = false
  const pending = backupDistribution(join(base, 'timeout'), async (url, init) => {
    if (url.href === cdn) return new Response(null, redirect('/next'))
    if (url.pathname !== '/next') return request(url, init)
    assert.equal(init.signal, controller.signal)
    return new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(Uint8Array.of(0))
          setImmediate(() => controller.abort())
        },
        cancel() {
          cancelled = true
        },
      }),
    )
  })
  await assert.rejects(pending, /plugins\/packages/)
  assert(cancelled)
})
