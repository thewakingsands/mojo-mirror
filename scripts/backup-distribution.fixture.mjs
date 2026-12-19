// Preloaded only in the CLI subprocess. Never contact production during a test.
const routes = JSON.parse(process.env.BACKUP_TEST_ROUTES)

globalThis.fetch = async (url) => {
  const route = routes[url.href]
  if (!route) throw new Error(`Unexpected GET ${url}`)
  if (route.error) throw new TypeError('fetch failed', { cause: new Error(`${route.error} ${url}`) })
  return new Response(route.body ? Buffer.from(route.body, 'base64') : null, route)
}
