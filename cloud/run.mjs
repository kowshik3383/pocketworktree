import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [source, workspace, output] = process.argv.slice(2).map(path => resolve(path));
const { POCKET_TASK_ID: taskId, POCKET_PROMPT: prompt, POCKET_BASE: base, POCKET_MODEL: model } = process.env;
const providerKey = process.env.POCKET_PROVIDER_KEY;
const providerVariables = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  google: 'GOOGLE_GENERATIVE_AI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  opencode: 'OPENCODE_API_KEY',
};
const providerVariable = providerVariables[(model || '').split('/')[0]];
if (!/^[a-f0-9-]{36}$/.test(taskId || '') || !prompt?.trim() || prompt.length > 4000 ||
    !base || !providerVariable || !providerKey) {
  throw new Error('Set a supported POCKET_MODEL and POCKET_PROVIDER_KEY, and provide a valid task.');
}

mkdirSync(output, { recursive: true });
const gitDirectory = join(source, '.git');
const git = (args) => execFileSync('git', [
  '--git-dir', gitDirectory, '--work-tree', workspace,
  '-c', 'core.hooksPath=/dev/null', ...args,
], { cwd: workspace, env: { ...process.env, GIT_INDEX_FILE: join(output, 'review.index') }, maxBuffer: 4_000_000 });
const baseCommit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
mkdirSync(workspace, { recursive: true });
cpSync(source, workspace, { recursive: true, verbatimSymlinks: true, filter: path => path !== gitDirectory });

const identity = ['--user', String(process.getuid()) + ':' + String(process.getgid())];
const sandbox = [
  'run', '--rm', ...identity, '--cpus', '2', '--memory', '3g', '--pids-limit', '512',
  '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--env', 'HOME=/tmp', '--env', 'CI=1', '--volume', workspace + ':/workspace',
];
const outputLimit = 36_000;
function run(command, args, env, timeout) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { env, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    let lastLine = '';
    let agentError = false;
    const capture = (chunk) => {
      const text = chunk.toString();
      log = (log + text).slice(-(outputLimit + 4096));
      const lines = (lastLine + text).split('\n');
      lastLine = lines.pop().slice(-16_384);
      for (const line of lines) {
        try { if (JSON.parse(line)?.type === 'error') agentError = true; } catch {}
      }
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.on('error', fail);
    child.on('close', (code, signal) => {
      try { if (JSON.parse(lastLine)?.type === 'error') agentError = true; } catch {}
      done({ code: agentError && code === 0 ? 1 : code ?? 1, signal, log: log.replaceAll(providerKey, '[redacted]').slice(-outputLimit) });
    });
  });
}

console.log('Running OpenCode in an isolated job checkout.');
const agent = await run('docker', [
  ...sandbox, '--env', providerVariable, 'pocketworktree-worker',
  'run', '--standalone', '--auto', '--format', 'json', '--model', model, 'Task:\n' + prompt,
], { PATH: process.env.PATH, HOME: process.env.HOME, [providerVariable]: providerKey }, 19 * 60_000);
console.log(agent.code === 0 ? 'OpenCode completed.' : 'OpenCode reported an error.');
const checks = [];
// Validate edits in a fresh container without the model credential.
const checkCommand = process.env.POCKET_CHECK;
if (agent.code === 0 && checkCommand?.trim()) {
  console.log('Running the configured repository check.');
  checks.push({ name: checkCommand, ...await run('docker', [
    ...sandbox, '--entrypoint', '/bin/bash', 'pocketworktree-worker', '-lc', checkCommand,
  ], { PATH: process.env.PATH, HOME: process.env.HOME }, 5 * 60_000) });
}
git(['read-tree', baseCommit]);
git(['add', '--all', '--', '.']);
const diffArgs = ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color'];
const files = git([...diffArgs, '--name-only', '-z', baseCommit, '--']).toString().split('\0').filter(Boolean);
const patch = git([...diffArgs, '--binary', '--full-index', baseCommit, '--']);
if (patch.length > 2_000_000) throw new Error('The generated patch exceeds 2 MB. Split the task into smaller changes.');
const digest = createHash('sha256').update(patch).digest('hex');
writeFileSync(join(output, 'review.patch'), patch);
writeFileSync(join(output, 'result.json'), JSON.stringify({
  taskId, base, baseCommit, files, digest, agentCode: agent.code, checks,
}));
writeFileSync(join(output, 'activity.txt'), agent.log);
console.log('Captured ' + files.length + ' changed files.');
