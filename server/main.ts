import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { migrate } from './db.ts'

const config = loadConfig()
if (!config.oidc && !config.dev) {
  console.error('OIDC_ISSUER is not set. Outside NODE_ENV=development nobody could log in.')
  process.exit(1)
}
// Development mode has a login form that takes any user name. It must never face a network.
if (config.dev && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.publicUrl).hostname)) {
  console.error(`NODE_ENV=development lets anyone log in as anyone, and PUBLIC_URL is ${config.publicUrl}. Refusing to start.`)
  process.exit(1)
}
if (config.oidc && !config.oidc.allowedGroup) {
  console.warn('OIDC_ALLOWED_GROUP is not set: everyone the identity provider admits may log in.')
}

const app = createApp(config)
const applied = await migrate(app.db)
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`)

app.server.listen(config.port, () => {
  console.log(`schnipsel on :${config.port} (${config.publicUrl})${config.dev ? ', development' : ''}`)
})

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    console.log(`${signal}: shutting down`)
    app.close().then(() => process.exit(0), () => process.exit(1))
  })
}
