#!/usr/bin/env node
/**
 * 功能说明：为 Codex、Claude Code、Cursor 安装或检查指定 Agent skill。
 * 日期：2026-12-17
 * 主要接口：install、doctor
 */
import { spawn } from 'node:child_process'
import { appendFile, cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARGETS = ['codex', 'claude', 'cursor']
const SKILLS = {
  'bootstrap-project-ai-governance': {
    claudeInstruction: 'For requests to initialize, bootstrap, migrate, harden, standardize, or audit project AI governance, first read `SKILL.md` and all files in `references/`. Use the templates as output skeletons, preserve existing project conventions, establish Git commit governance, and use project-memory protocol v0.2 without inventing facts or compatibility.',
    cursorDescription: 'Bootstrap or migrate tool-agnostic project AI governance, Git commit governance, design-system documentation, cross-Agent adapters, and executable project memory protocol v0.2.',
    cursorReferences: ['references/discovery.md', 'references/document-contracts.md', 'references/git-governance.md', 'references/runtime-memory.md', 'references/acceptance.md'],
  },
  'challenge-plan': {
    claudeInstruction: 'For plan-review requests such as 反对者视角、反驳方案、质疑计划、计划审查、方案优劣、MVP裁剪、更简单替代方案、方案风险审查或真实推荐, first read `SKILL.md` and `references/karpathy-guidelines.md` in this directory. Apply the workflow only when those requests are relevant.',
    cursorDescription: 'Review a product, technical, or implementation plan from an adversarial perspective. Trigger phrases include 反对者视角, 反驳方案, 质疑计划, 计划审查, MVP裁剪, 更简单替代方案 and 真实推荐.',
    cursorReferences: ['references/karpathy-guidelines.md'],
  },
  'code-review': {
    claudeInstruction: 'For Git commit-range review requests such as 代码审查, code review, git review, 审查提交, 分析提交, PR 审查 or MR 审查, first read `SKILL.md` and use `references/report_template.md` when producing the report.',
    cursorDescription: 'Review a Git commit range and report P0/P1/P2 risks. Trigger phrases include 代码审查, code review, git review, 审查提交, 分析提交, PR 审查 and MR 审查.',
    cursorReferences: ['references/report_template.md'],
  },
  'engineering-discipline': {
    claudeInstruction: 'For non-trivial coding, debugging, review, dependency, verification, or delivery work, first read `SKILL.md` and apply its engineering-discipline workflow. Keep simple tasks proportionate to their risk.',
    cursorDescription: 'Apply tool-agnostic engineering discipline to non-trivial coding, debugging, verification, dependency, and delivery work.',
    cursorReferences: [],
  },
}
const FLAT_ESLINT_CONFIG_FILES = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts']
const LEGACY_ESLINT_CONFIG_FILES = ['.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yaml', '.eslintrc.yml']
const IGNORED_SCAN_DIRS = new Set(['.git', '.next', '.turbo', 'build', 'coverage', 'dist', 'node_modules', 'out', 'vendor'])
const LINT_SCRIPT = 'agent-skills:lint:eslint'

function usage() {
  return ['Usage:', '  agent-skills install <skill> [--target codex|claude|cursor|all] [--project PATH] [--force]', '  agent-skills doctor [skill] [--target codex|claude|cursor|all] [--project PATH]', '', `Available skills: ${Object.keys(SKILLS).join(', ')}`].join('\n')
}

function skillConfig(skillName) {
  const config = SKILLS[skillName]
  if (!config) throw new Error(`Unsupported skill: ${skillName}. Available skills: ${Object.keys(SKILLS).join(', ')}`)
  return config
}

function claudeMarkers(skillName) {
  return {
    start: `<!-- agent-skills:${skillName}:start -->`,
    end: `<!-- agent-skills:${skillName}:end -->`,
  }
}

function parseOptions(args) {
  const options = { target: 'all', project: resolve('.'), force: false }
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === '--force') {
      options.force = true
      continue
    }
    if (argument === '--target' || argument === '--project') {
      const value = args[index + 1]
      if (!value) throw new Error(`${argument} requires a value.`)
      options[argument.slice(2)] = argument === '--project' ? resolve(value) : value
      index += 1
      continue
    }
    throw new Error(`Unknown option: ${argument}`)
  }
  if (options.target !== 'all' && !TARGETS.includes(options.target)) throw new Error(`Unsupported target: ${options.target}`)
  return options
}

function selectedTargets(target) {
  return target === 'all' ? TARGETS : [target]
}

function codexHome() {
  return process.env.CODEX_HOME || join(homedir(), '.codex')
}

function sourceSkill(skillName) {
  return join(PACKAGE_ROOT, 'skills', skillName)
}

function payloadPath(skillName, target, project) {
  return target === 'codex' ? join(codexHome(), 'skills', skillName) : join(project, '.agent-skills', skillName)
}

function cursorRule(skillName) {
  const config = skillConfig(skillName)
  const references = config.cursorReferences.map((path) => ` and @.agent-skills/${skillName}/${path}`).join('')
  return ['---', `description: ${config.cursorDescription}`, 'alwaysApply: false', '---', '', `When this rule matches, read @.agent-skills/${skillName}/SKILL.md${references} before responding. Apply that workflow only to the relevant request.`, ''].join('\n')
}

function claudeImport(skillName) {
  const { start, end } = claudeMarkers(skillName)
  return [start, `@.agent-skills/${skillName}/claude.md`, end].join('\n')
}

function claudeAdapter(skillName) {
  return [`# ${skillName}`, '', skillConfig(skillName).claudeInstruction, ''].join('\n')
}

async function copySkill(skillName, destination) {
  await mkdir(dirname(destination), { recursive: true })
  await cp(sourceSkill(skillName), destination, {
    recursive: true,
    force: true,
  })
}

function packageManager(project, packageJson) {
  const declared = packageJson.packageManager?.split('@')[0]
  const supported = ['npm', 'pnpm', 'yarn', 'bun']
  if (declared && !supported.includes(declared)) throw new Error(`Unsupported packageManager "${packageJson.packageManager}" in ${join(project, 'package.json')}.`)

  const lockfiles = [
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun'],
  ].filter(([filename]) => existsSync(join(project, filename)))
  const managers = [...new Set(lockfiles.map(([, manager]) => manager))]
  if (managers.length > 1) throw new Error(`Conflicting package-manager lockfiles in ${project}: ${lockfiles.map(([filename]) => filename).join(', ')}.`)
  if (declared && managers.length && managers[0] !== declared) {
    throw new Error(`packageManager is "${declared}" but ${lockfiles.map(([filename]) => filename).join(', ')} indicates "${managers[0]}" in ${project}.`)
  }
  return declared || managers[0] || 'npm'
}

function managerCommand(manager, action, values = []) {
  const commands = {
    npm: { add: ['install', '--save-dev'], run: ['run'], exec: ['exec', '--'] },
    pnpm: { add: ['add', '--save-dev'], run: ['run'], exec: ['exec'] },
    yarn: { add: ['add', '--dev'], run: ['run'], exec: ['run'] },
    bun: { add: ['add', '--dev'], run: ['run'], exec: ['run'] },
  }
  return [manager, [...commands[manager][action], ...values]]
}

function runCommand(command, args, cwd) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`${command} ${args.join(' ')} exited with code ${code}.`))
    })
  })
}

function isDeclared(packageJson, dependency) {
  return ['dependencies', 'devDependencies', 'optionalDependencies']
    .some((section) => Object.hasOwn(packageJson[section] || {}, dependency))
}

function dependencyVersion(packageJson, dependency) {
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const version = packageJson[section]?.[dependency]
    if (version) return version
  }
  return null
}

function supportsLegacyEslintConfig(version) {
  const match = String(version || '').match(/^\s*[~^=v]*(\d+)/)
  return Boolean(match && Number(match[1]) <= 8)
}

async function containsTypeScript(project) {
  const pending = [project]
  while (pending.length) {
    const current = pending.pop()
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!IGNORED_SCAN_DIRS.has(entry.name) && !entry.name.startsWith('.')) pending.push(join(current, entry.name))
      } else if (/\.(?:ts|tsx|mts|cts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        return true
      }
    }
  }
  return false
}

function generatedEslintConfig(hasTypeScript) {
  const ignores = "  { ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/coverage/**', '**/.next/**', '**/.turbo/**', '**/out/**'] },"
  if (!hasTypeScript) {
    return [
      'export default [',
      ignores,
      "  { files: ['**/*.{js,jsx,mjs,cjs}'], languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } }, rules: { 'no-unused-vars': 'warn' } },",
      ']',
      '',
    ].join('\n')
  }
  return [
    "import tseslint from 'typescript-eslint'",
    '',
    'export default [',
    ignores,
    "  { files: ['**/*.{js,jsx,mjs,cjs}'], languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } }, rules: { 'no-unused-vars': 'warn' } },",
    "  { files: ['**/*.{ts,tsx,mts,cts}'], languageOptions: { parser: tseslint.parser }, plugins: { '@typescript-eslint': tseslint.plugin }, rules: { '@typescript-eslint/no-unused-vars': 'warn' } },",
    ']',
    '',
  ].join('\n')
}

async function ensureGovernanceTooling(project) {
  const packagePath = join(project, 'package.json')
  if (!existsSync(packagePath)) {
    console.log('Skipped ESLint/Husky setup: no package.json in the target project.')
    return
  }

  let packageJson
  try {
    packageJson = JSON.parse(await readFile(packagePath, 'utf8'))
  } catch (error) {
    throw new Error(`Cannot read ${packagePath}: ${error.message}`)
  }
  const manager = packageManager(project, packageJson)
  const hasTypeScript = await containsTypeScript(project)
  const hasFlatConfig = FLAT_ESLINT_CONFIG_FILES.some((filename) => existsSync(join(project, filename)))
  const hasLegacyConfig = Boolean(packageJson.eslintConfig) || LEGACY_ESLINT_CONFIG_FILES.some((filename) => existsSync(join(project, filename)))
  const hasEslintConfig = hasFlatConfig || hasLegacyConfig
  const eslintVersion = dependencyVersion(packageJson, 'eslint')
  const legacyNeedsProjectLint = hasLegacyConfig && !hasFlatConfig && eslintVersion && !supportsLegacyEslintConfig(eslintVersion)
  if (legacyNeedsProjectLint && typeof packageJson.scripts?.lint !== 'string') {
    throw new Error(`The project has a legacy ESLint config and ESLint version "${eslintVersion}" but no reusable lint script. Resolve this config/version conflict before enabling Husky.`)
  }
  const eslintPackage = hasLegacyConfig && !hasFlatConfig ? 'eslint@^8.57.0' : 'eslint'
  const missing = [
    ...(!isDeclared(packageJson, 'eslint') ? [eslintPackage] : []),
    ...(!isDeclared(packageJson, 'husky') ? ['husky'] : []),
    ...(!hasEslintConfig && hasTypeScript ? ['typescript-eslint', 'typescript'] : []),
  ]
  if (missing.length) {
    const [command, args] = managerCommand(manager, 'add', missing)
    console.log(`Installing ${missing.join(', ')} with ${manager}...`)
    await runCommand(command, args, project)
    packageJson = JSON.parse(await readFile(packagePath, 'utf8'))
  }

  if (!hasEslintConfig) {
    await writeFile(join(project, 'eslint.config.mjs'), generatedEslintConfig(hasTypeScript), 'utf8')
    console.log(`Created ${join(project, 'eslint.config.mjs')}.`)
  }

  packageJson.scripts ||= {}
  if (typeof packageJson.scripts !== 'object' || Array.isArray(packageJson.scripts)) {
    throw new Error(`Expected scripts in ${packagePath} to be a JSON object.`)
  }
  if (!Object.hasOwn(packageJson.scripts, LINT_SCRIPT)) {
    packageJson.scripts[LINT_SCRIPT] = legacyNeedsProjectLint ? packageJson.scripts.lint : 'eslint .'
  } else if (!packageJson.scripts[LINT_SCRIPT].includes('eslint')) {
    throw new Error(`Refusing to replace existing ${LINT_SCRIPT} script in ${packagePath}.`)
  }
  const prepare = packageJson.scripts.prepare || ''
  if (!/\bhusky\b/.test(prepare)) packageJson.scripts.prepare = prepare ? `${prepare} && husky` : 'husky'
  await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8')

  const huskyDirectory = join(project, '.husky')
  await mkdir(huskyDirectory, { recursive: true })
  const hookPath = join(huskyDirectory, 'pre-commit')
  const hook = existsSync(hookPath) ? await readFile(hookPath, 'utf8') : ''
  if (!hook.includes(LINT_SCRIPT)) {
    const [, runArgs] = managerCommand(manager, 'run', [LINT_SCRIPT])
    await writeFile(hookPath, `${hook}${hook && !hook.endsWith('\n') ? '\n' : ''}${manager} ${runArgs.join(' ')}\n`, 'utf8')
  }

  const gitOutput = (args) => new Promise((resolvePromise) => {
    const child = spawn('git', ['-C', project, ...args], { stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk.toString() })
    child.once('error', () => resolvePromise({ code: 1, output: '' }))
    child.once('exit', (code) => resolvePromise({ code, output: output.trim() }))
  })
  const gitRoot = await gitOutput(['rev-parse', '--show-toplevel'])
  let hookActivationSkipped = false
  if (gitRoot.code === 0) {
    const hooksPath = await gitOutput(['config', '--local', '--get', 'core.hooksPath'])
    if (hooksPath.code === 0 && hooksPath.output !== '.husky/_') {
      hookActivationSkipped = true
      console.log(`Preserved existing Git core.hooksPath "${hooksPath.output}"; Husky hook activation was skipped.`)
    } else {
      const [command, args] = managerCommand(manager, 'exec', ['husky'])
      await runCommand(command, args, project)
    }
  } else {
    hookActivationSkipped = true
    const [command, args] = managerCommand(manager, 'run', ['prepare'])
    console.log(`Husky files are configured; after git init, run "${command} ${args.join(' ')}" to activate the hook.`)
  }
  console.log(`${hookActivationSkipped ? 'Configured ESLint and Husky files' : 'Configured ESLint and activated Husky'} for ${project}.`)
}

async function preflightInstall(skillName, targets, options) {
  const payloads = new Set(targets.map((target) => payloadPath(skillName, target, options.project)))
  if (options.force) return
  for (const payload of payloads) {
    if (existsSync(payload)) throw new Error(`${payload} already exists. Re-run with --force to update it.`)
  }
  if (targets.includes('cursor')) {
    const rulePath = join(options.project, '.cursor', 'rules', `${skillName}.mdc`)
    if (existsSync(rulePath)) throw new Error(`${rulePath} already exists. Re-run with --force to update it.`)
  }
}

async function install(skillName, options) {
  skillConfig(skillName)
  const targets = selectedTargets(options.target)
  await preflightInstall(skillName, targets, options)
  if (skillName === 'bootstrap-project-ai-governance') await ensureGovernanceTooling(options.project)
  const payloads = new Set(targets.map((target) => payloadPath(skillName, target, options.project)))
  for (const payload of payloads) await copySkill(skillName, payload)

  if (targets.includes('claude')) {
    const payload = payloadPath(skillName, 'claude', options.project)
    await writeFile(join(payload, 'claude.md'), claudeAdapter(skillName), 'utf8')
    const claudePath = join(options.project, 'CLAUDE.md')
    const current = existsSync(claudePath) ? await readFile(claudePath, 'utf8') : ''
    const { start } = claudeMarkers(skillName)
    if (!current.includes(start)) await appendFile(claudePath, `${current && !current.endsWith('\n') ? '\n' : ''}${claudeImport(skillName)}\n`, 'utf8')
  }

  if (targets.includes('cursor')) {
    const rulePath = join(options.project, '.cursor', 'rules', `${skillName}.mdc`)
    await mkdir(dirname(rulePath), { recursive: true })
    await writeFile(rulePath, cursorRule(skillName), 'utf8')
  }
  console.log(`Installed ${skillName} for ${targets.join(', ')}.`)
}

async function doctor(skillName, options) {
  skillConfig(skillName)
  const problems = []
  const { start, end } = claudeMarkers(skillName)
  for (const target of selectedTargets(options.target)) {
    const skillPath = join(payloadPath(skillName, target, options.project), 'SKILL.md')
    if (!existsSync(skillPath)) problems.push(`${target}: missing ${skillPath}`)
    if (target === 'claude') {
      const claudePath = join(options.project, 'CLAUDE.md')
      const content = existsSync(claudePath) ? await readFile(claudePath, 'utf8') : ''
      if (!content.includes(start) || !content.includes(end)) problems.push(`claude: missing managed import in ${claudePath}`)
    }
    if (target === 'cursor') {
      const rulePath = join(options.project, '.cursor', 'rules', `${skillName}.mdc`)
      if (!existsSync(rulePath)) problems.push(`cursor: missing ${rulePath}`)
    }
  }
  if (problems.length) throw new Error(problems.join('\n'))
  console.log(`${skillName} is installed correctly.`)
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'install') {
    const [skillName, ...args] = rest
    if (!skillName) throw new Error(usage())
    await install(skillName, parseOptions(args))
    return
  }
  if (command === 'doctor') {
    const [maybeSkillName, ...args] = rest
    const skillName = maybeSkillName && !maybeSkillName.startsWith('--') ? maybeSkillName : 'challenge-plan'
    await doctor(skillName, parseOptions(maybeSkillName === skillName ? args : rest))
    return
  }
  throw new Error(usage())
}

main().catch((error) => {
  console.error(`Error: ${error.message}`)
  process.exitCode = 1
})
