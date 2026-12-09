// npm run dev: the API server in development mode (dev-login on, restarts on change) and the Vite
// dev server in front of it. Start the database first with npm run dev:db.
import { spawn, type ChildProcess } from 'node:child_process'

const env = {
  ...process.env,
  NODE_ENV: 'development',
  PORT: process.env.PORT ?? '3000',
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://schnipsel:schnipsel@127.0.0.1:5439/schnipsel',
  PUBLIC_URL: process.env.PUBLIC_URL ?? 'http://localhost:5173',
}

const children: ChildProcess[] = [
  spawn(process.execPath, ['--watch-path=server', '--watch-path=shared', '--disable-warning=ExperimentalWarning', 'server/main.ts'], { env, stdio: 'inherit' }),
  spawn('npx', ['vite'], { env, stdio: 'inherit' }),
]

const stop = () => {
  for (const c of children) c.kill('SIGTERM')
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const c of children) c.on('exit', (code) => code && stop())
