import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const directories: string[] = []
type Finding = { severity: string; via: unknown[] }
const severityNames = ['info', 'low', 'moderate', 'high', 'critical']

function report(vulnerabilities: Record<string, Finding> = {}) {
  return { auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: {
    ...Object.fromEntries(severityNames.map(severity => [severity,
      Object.values(vulnerabilities).filter(finding => finding.severity === severity).length])),
    total: Object.keys(vulnerabilities).length,
  } } }
}

/** A copy of this project holding the script and its lockfile, so a test can change what depends on what. */
function projectCopy() {
  const directory = mkdtempSync(join(tmpdir(), 'money-audit-copy-'))
  directories.push(directory)
  for (const file of ['scripts/audit-production.mjs', 'package.json', 'package-lock.json']) {
    mkdirSync(dirname(join(directory, file)), { recursive: true })
    cpSync(file, join(directory, file))
  }
  return directory
}

/** Exercise the real script with a local npm stub; no registry request is possible. */
function audit(payload: unknown, status = 0, options: {
  signal?: boolean; missingNpm?: boolean; project?: string
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'money-audit-report-'))
  directories.push(directory)
  if (!options.missingNpm) {
    const stub = join(directory, 'npm')
    writeFileSync(stub, `#!${process.execPath}\n` +
      (options.signal ? 'process.kill(process.pid, "SIGTERM");\n' :
        `process.stdout.write(${JSON.stringify(JSON.stringify(payload))});\nprocess.exit(${status});\n`))
    chmodSync(stub, 0o755)
  }
  const project = options.project ?? resolve('.')
  const result = spawnSync(process.execPath, [join(project, 'scripts/audit-production.mjs')], {
    cwd: project, env: { ...process.env, PATH: directory }, encoding: 'utf8', timeout: 10_000,
  })
  if (result.error) throw result.error
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('production audit gate', () => {
  it('accepts a complete clean audit', () => {
    expect(audit(report())).toEqual(expect.objectContaining({ status: 0, output: expect.stringContaining('audit passed') }))
  })

  it('rejects a valid audit containing an unexpected vulnerability', () => {
    const result = audit(report({ unsafe: { severity: 'high', via: [{ severity: 'high', url: 'https://example.com/advisory' }] } }), 1)
    expect(result.status).toBe(1)
    expect(result.output).toContain('unsafe: high')
  })

  it.each([
    ['registry error', { error: { code: 'ENOAUDIT', summary: 'Registry unavailable' } }, 1],
    ['empty JSON', {}, 0],
    ['missing findings', { auditReportVersion: 2, metadata: report().metadata }, 0],
    ['wrong findings shape', { ...report(), vulnerabilities: [] }, 0],
    ['inconsistent counts', { ...report(), metadata: { vulnerabilities: { ...report().metadata.vulnerabilities, total: 1 } } }, 0],
    ['malformed finding', report({ invalid: { severity: 'low', via: [null] } }), 1],
    ['unknown process status', report(), 2],
    ['failed process with empty findings', report(), 1],
  ])('does not report a passed audit for %s', (_name, payload, status) => {
    const result = audit(payload, status as number)
    expect(result.status).toBe(1)
    expect(result.output).not.toMatch(/audit passed/i)
  })

  it.each([{ missingNpm: true }, { signal: true }])('rejects an audit subprocess that could not finish: %j', options => {
    const result = audit(report(), 0, options)
    expect(result.status).toBe(1)
    expect(result.output).toContain('could not run to completion')
  })
})

describe('zod GHSA-mrhx-c7xc-m3w5 exception', () => {
  const ZOD = 'https://github.com/advisories/GHSA-mrhx-c7xc-m3w5'
  const zodNodes = ['node_modules/zod', 'node_modules/@reown/appkit-wallet/node_modules/zod']
  const zod = (nodes: string[] | null = zodNodes, severity = 'high') =>
    ({ severity, via: [{ severity, url: ZOD }], ...(nodes ? { nodes } : {}) }) as Finding
  const findings = (finding = zod()): Record<string, Finding> => ({
    zod: finding,
    '@reown/appkit-wallet': { severity: 'high', via: ['zod'] },
    '@reown/appkit': { severity: 'high', via: ['@reown/appkit-wallet'] },
    '@coinbase/cdp-sdk': { severity: 'high', via: ['zod'] },
  })

  /** A copy whose lockfile has the zod 3 copies and these production dependents of them, and no others. */
  function zodProject(dependents: Record<string, Record<string, string>>) {
    const project = projectCopy()
    const path = join(project, 'package-lock.json')
    const lockfile = JSON.parse(readFileSync(path, 'utf8'))
    for (const [name, entry] of Object.entries<Record<string, unknown>>(lockfile.packages)) {
      if (!entry.dev) delete (entry.dependencies as Record<string, string> | undefined)?.zod
      if (name.endsWith('node_modules/zod')) delete lockfile.packages[name]
    }
    lockfile.packages['node_modules/zod'] = { version: '3.25.76' }
    lockfile.packages['node_modules/@reown/appkit-wallet/node_modules/zod'] = { version: '3.22.4' }
    for (const [name, dependencies] of Object.entries(dependents)) {
      lockfile.packages[name] = { ...lockfile.packages[name], dependencies }
    }
    writeFileSync(path, JSON.stringify(lockfile))
    return project
  }
  const reachedThrough = {
    'node_modules/@coinbase/cdp-sdk': { zod: '^3.25.76' },
    'node_modules/@reown/appkit-wallet': { zod: '3.22.4' },
  }

  it('accepts zod reached only through @reown/appkit-wallet and @coinbase/cdp-sdk', () => {
    const result = audit(report(findings()), 1, { project: zodProject(reachedThrough) })
    expect(result.status).toBe(0)
    expect(result.output).toContain('GHSA-mrhx-c7xc-m3w5')
  })

  it('rejects a zod copy another production package depends on, outside Reown and Coinbase', () => {
    const result = audit(report(findings()), 1,
      { project: zodProject({ ...reachedThrough, 'node_modules/some-wallet-sdk': { zod: '^3.22.4' } }) })
    expect(result.status).toBe(1)
    expect(result.output).toContain('zod: high')
  })

  it.each([
    ['reports no installed copy', zod(null)],
    ['reports a copy nothing depends on', zod(['node_modules/orphan/node_modules/zod'])],
    ['is rated at another severity', zod(zodNodes, 'critical')],
  ])('rejects a zod finding that %s', (_name, finding) => {
    const result = audit(report(findings(finding)), 1, { project: zodProject(reachedThrough) })
    expect(result.status).toBe(1)
    expect(result.output).toContain('Unexpected production vulnerabilities')
  })
})
