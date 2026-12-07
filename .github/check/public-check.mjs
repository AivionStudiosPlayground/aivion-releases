// Looks at the version everyone gets, as it is installed on a computer to try it on (#133). The
// smoke tests run a build for this computer, which checks no licence and honours their hooks;
// what only the public version does is looked at here: that it refuses a port for developer
// tools, and that it checks a licence also when its program has another name.
//
// It runs on a fresh Windows of GitHub, thrown away after: scripts/release.ps1 -Publish uploads
// the version as a draft and starts the workflow try.yml of the repository with the installers,
// which installs it out of sight and runs this, as .github/check/public-check.mjs put there by
// scripts/releases-repo.ps1. By hand it runs on a test computer, never on the one Aivion is
// made on: the public version links its docs in Herd and makes a key in the TPM, as it does for
// a user. It leaves its settings in a folder of its own under %TEMP%, and takes the key it made
// out of the TPM again.
//
//   node scripts/public-check.mjs [folder of the installed app]

import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const folder = process.argv[2] ?? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Aivion')
const program = join(folder, 'Aivion.exe')
if (!existsSync(program)) {
  console.log(`Aivion.exe is not in ${folder}. Name the folder of the installed app.`)
  process.exit(2)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let failed = false
const step = (ok, text) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${text}`)
  if (!ok) failed = true
}

/** Starts a program and tells how it ended, or that it still ran after `patience`. */
function run(file, args, patience) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: 'ignore', windowsHide: true })
    const timer = setTimeout(() => resolve({ child, ran: true, code: null }), patience)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve({ child, ran: false, code })
    })
  })
}

function stop(child) {
  return new Promise((resolve) => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => resolve()))
}

/** Takes the key the public version made in the TPM out again: a test leaves none behind. */
async function forgetKey(settings, scriptFolder) {
  try {
    const kept = JSON.parse(await readFile(join(settings, 'device-key.json'), 'utf8'))
    if (kept.kind !== 'tpm') return
    const script = await readFile(join(scriptFolder, 'resources', 'licence', 'device-key.ps1'), 'utf8')
    const head = `$Action = 'remove'\n$Name = '${String(kept.name).replace(/'/g, "''")}'\n`
    const encoded = Buffer.from(head + script, 'utf16le').toString('base64')
    await new Promise((resolve) =>
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true }, () => resolve())
    )
  } catch {
    // No key was made.
  }
}

const work = await mkdtemp(join(tmpdir(), 'aivion-public-'))
try {
  // 1. A port for developer tools would let the page be changed from outside, the lock taken away.
  const port = await run(program, ['--remote-debugging-port=9229', `--user-data-dir=${join(work, 'port')}`], 20_000)
  if (port.ran) await stop(port.child)
  step(!port.ran && port.code !== 0, 'refuses to start with a port for developer tools')

  // 2. Under another name the licence is checked as well: Electron tells a build for this
  // computer by the name of its program, and electron.exe passed for one until 0.63.2.
  const copy = join(work, 'renamed')
  await cp(folder, copy, { recursive: true })
  await rename(join(copy, 'Aivion.exe'), join(copy, 'electron.exe'))
  const settings = join(work, 'settings')
  const renamed = await run(join(copy, 'electron.exe'), [`--user-data-dir=${settings}`], 1000)
  const logFile = join(settings, 'logs', 'aivion.log')
  let log = ''
  for (let look = 0; look < 60 && !log.includes('[licence] proofs come from'); look++) {
    await sleep(1000)
    log = await readFile(logFile, 'utf8').catch(() => '')
  }
  await stop(renamed.child)
  step(log.includes('[licence] proofs come from https://'), 'checks a licence, also as electron.exe')
  step(!log.includes('development build'), 'takes itself for the installed app, also as electron.exe')
  await forgetKey(settings, copy)
} finally {
  await sleep(1000)
  await rm(work, { recursive: true, force: true }).catch(() => undefined)
}

console.log(failed ? '\nThe public version is not as it should be. Do not publish it.' : '\nThe public version is as it should be.')
process.exit(failed ? 1 : 0)
