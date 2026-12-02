#!/usr/bin/env python3
"""One reviewed GitHub run, one disposable Docker Sandbox. No host mounts."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import signal
import subprocess
import sys
import time
import uuid

REPO = 'tnunamak/faravan'
WORKFLOW = '.github/workflows/lending-journey.yml'
WORKFLOWS = {WORKFLOW: 'lending-journey', '.github/workflows/ci.yml': 'linux'}
PYTHON_TESTS = "Run python3 -m unittest discover -s scripts/ci -p 'test_*.py' -v"
REQUIRED_STEPS = {
    WORKFLOW: {PYTHON_TESTS,
               'Run node --test --test-reporter=tap --test-force-exit tests/journey-lending-walk.test.mjs'},
    '.github/workflows/ci.yml': {PYTHON_TESTS, 'Run npm run test:fast',
                                 'UI tests and built bundle is current', 'Tray vet and tests',
                                 'Check public tree dependencies'},
}
KIT = 'docker.io/sbx/shell@sha256:0487acf829e0da5048ceebf34412411108c66b465d673d8d740102f30d748e17'
RUNNER_URL = 'https://github.com/actions/runner/releases/download/v2.338.2/actions-runner-linux-x64-2.338.2.tar.gz'
RUNNER_SHA = 'baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40'
SERVICES = ('anthropic', 'copilot', 'cursor', 'devin', 'droid',
            'google', 'groq', 'mistral', 'nebius', 'openai', 'openrouter', 'xai')
DENIED_NETWORKS = ('10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,'
                   '100.64.0.0/10,127.0.0.0/8,::1/128,fc00::/7,fe80::/10,'
                   '*.anthropic.com,anthropic.com,*.openai.com,openai.com,'
                   '*.chatgpt.com,chatgpt.com')
ALLOWED_NETWORKS = ('github.com,api.github.com,codeload.github.com,*.githubusercontent.com,'
                    '*.actions.githubusercontent.com,'
                    '*.actions.github.com,registry.npmjs.org,nodejs.org,'
                    '*.blob.core.windows.net,archive.ubuntu.com,'
                    'security.ubuntu.com,ports.ubuntu.com,deb.debian.org,'
                    'security.debian.org,dhi.io,go.dev,dl.google.com,'
                    'proxy.golang.org,sum.golang.org,storage.googleapis.com,'
                    'cdn.playwright.dev,playwright.download.prss.microsoft.com')


def invoke(args, *, data=None, env=None, timeout=120):
    result = subprocess.run(args, input=data, capture_output=True, text=True,
                            env=env, timeout=timeout)
    if result.returncode:
        # Never include raw runner output, API bodies or enrollment material.
        raise RuntimeError(f'{Path(args[0]).name} exited {result.returncode}')
    return result.stdout


def github(path, method='GET', body=None):
    args = ['gh', 'api', '--method', method, f'repos/{REPO}/{path}']
    if body is not None:
        args += ['--input', '-']
    output = invoke(args, data=json.dumps(body) if body is not None else None)
    return json.loads(output) if output.strip() else None


def save(path, state):
    temporary = path.with_suffix('.new')
    with temporary.open('w') as stream:
        os.chmod(temporary, 0o600)
        json.dump(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)
    directory = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def checked_run(run, sha, run_id):
    if (run.get('id') != run_id or run.get('head_sha') != sha or
            run.get('path') not in WORKFLOWS or
            run.get('head_repository', {}).get('full_name') != REPO or
            run.get('event') not in ('pull_request', 'push', 'workflow_dispatch')):
        raise RuntimeError('workflow identity mismatch')
    if run['event'] == 'workflow_dispatch' and run['path'] != '.github/workflows/ci.yml':
        raise RuntimeError('manual dispatch is not supported for this workflow')


def checked_job(job, state):
    required = {state['label']}
    if (job.get('name') != WORKFLOWS[state.get('workflow', WORKFLOW)] or
            set(job.get('labels', [])) != required or
            job.get('run_attempt') != state['runAttempt']):
        raise RuntimeError('job identity or labels mismatch')


def checked_workflow(run, state):
    """Bind GitHub's workflow revision as well as the checkout revision."""
    revision = state['workflowSha']
    if run['event'] == 'pull_request':
        pulls = run.get('pull_requests', [])
        if len(pulls) != 1:
            raise RuntimeError('ambiguous pull-request workflow')
        merge = github(f"git/ref/pull/{pulls[0]['number']}/merge")['object']['sha']
        commit = github(f'git/commits/{merge}')
        if merge != revision or state['sha'] not in {p['sha'] for p in commit['parents']}:
            raise RuntimeError('workflow merge revision changed')
    elif revision != state['sha']:
        raise RuntimeError('workflow revision differs from approved checkout')
    approved = github(f"contents/{state['workflow']}?ref={state['sha']}")['sha']
    executed = github(f"contents/{state['workflow']}?ref={revision}")['sha']
    if approved != executed:
        raise RuntimeError('workflow definition differs from approved source')


def job_hook(state):
    # Runner v2.338.2's JobHookProvider starts with an empty step environment;
    # ScriptHandler adds these values from GitHubContext, not workflow job env.
    # A failed hook alone does not stop always() steps. On the pinned Linux
    # runner the hook is a direct child of Runner.Worker. Terminate that exact
    # worker on rejection; the listener reports worker failure instead of
    # continuing its step evaluator. This code exists only inside the guest.
    expected = {'GITHUB_REPOSITORY': REPO, 'GITHUB_RUN_ID': str(state['runId']),
                'GITHUB_RUN_ATTEMPT': str(state['runAttempt']),
                'GITHUB_JOB': WORKFLOWS[state['workflow']],
                'GITHUB_WORKFLOW_SHA': state['workflowSha']}
    return '#!/bin/sh\nset -eu\ndeny() { kill -KILL "$PPID"; exit 1; }\n' + ''.join(
        f'test "${{{key}-}}" = {shlex.quote(value)} || deny\n' for key, value in expected.items())


def sandbox(home, *args, **kwargs):
    return invoke(['sbx', '--no-input', *args],
                  env={**os.environ, 'HOME': home}, **kwargs)


def clean(path, home):
    if not path.exists():
        return
    if path.is_symlink() or path.stat().st_uid != os.getuid():
        raise RuntimeError('unsafe runner journal')
    state = json.loads(path.read_text())
    saved_home = Path(state['sandboxHome'])
    stat = saved_home.stat()
    if [stat.st_dev, stat.st_ino] != state['sandboxHomeIdentity']:
        raise RuntimeError('original sandbox instance identity changed')
    home = str(saved_home)  # Never certify cleanup against the current run.env.
    name = state.get('name', '')
    if state.get('repo') != REPO or not re.fullmatch(r'faravan-ci-[0-9a-f]{32}', name):
        raise RuntimeError('invalid cleanup ownership')
    shadowed = state.get('shadowedServices', [])
    # Older controllers wrote github here. It is safe to remove only the
    # binding scoped to this proven sandbox. New runs still forbid it globally.
    if not isinstance(shadowed, list) or any(service not in (*SERVICES, 'github') for service in shadowed):
        raise RuntimeError('invalid scoped service in journal')
    # Exact unique name was persisted before either creation request. This also
    # reconciles lost create/JIT replies without guessing another runner's ID.
    inventory = json.loads(sandbox(home, 'ls', '--json'))
    entries = inventory if isinstance(inventory, list) else inventory.get('sandboxes', [])
    if any(entry.get('name') == name for entry in entries):
        sandbox(home, 'stop', name)
        sandbox(home, 'rm', '--force', name)
    inventory = json.loads(sandbox(home, 'ls', '--json'))
    entries = inventory if isinstance(inventory, list) else inventory.get('sandboxes', [])
    if any(entry.get('name') == name for entry in entries):
        raise RuntimeError('sandbox deletion not confirmed')
    present = set(sandbox(home, 'secret', 'ls', '--sandbox', name, '--quiet').splitlines()) if shadowed else set()
    for service in shadowed:
        if service in present:
            sandbox(home, 'secret', 'rm', service, '--sandbox', name, '--force')
    state['shadowedServices'] = []
    save(path, state)
    query = f'actions/runners?name={name}&per_page=100'
    runners = github(query)['runners']
    for runner in runners:
        if runner.get('name') == name:
            github(f"actions/runners/{runner['id']}", 'DELETE')
    if any(r.get('name') == name for r in github(query)['runners']):
        raise RuntimeError('runner deletion not confirmed')
    state['disposed'] = True
    save(path, state)


BOOTSTRAP = r'''set -eu
unset GH_TOKEN GITHUB_TOKEN SSH_AUTH_SOCK ANTHROPIC_API_KEY OPENAI_API_KEY
test ! -S /run/host-services/ssh-auth.sock
test ! -e "$2/.ssh"
test ! -e "$2/.config/gh"
test ! -e "$1"
mkdir -p /tmp/faravan-actions
cd /tmp/faravan-actions
curl --fail --silent --show-error --location __URL__ -o runner.tar.gz
echo '__SHA__  runner.tar.gz' | sha256sum --check --status
tar xzf runner.tar.gz
sudo ./bin/installdependencies.sh
./bin/Runner.Listener --version
'''.replace('__URL__', RUNNER_URL).replace('__SHA__', RUNNER_SHA)


def run(args, path):
    if not re.fullmatch('[0-9a-f]{40}', args.sha):
        raise RuntimeError('full reviewed commit SHA required')
    source = github(f'actions/runs/{args.run_id}')
    checked_run(source, args.sha, args.run_id)
    jobs = github(f'actions/runs/{args.run_id}/jobs?per_page=100')['jobs']
    jobs = [job for job in jobs if job.get('status') != 'completed']
    if len(jobs) != 1:
        raise RuntimeError('expected exactly one reviewed journey job')
    label = jobs[0].get('labels', [])
    match = re.fullmatch(r'faravan-ci-(\d+)-(\d+)-([0-9a-f]{40})', label[0]) if len(label) == 1 else None
    if not match or int(match[1]) != args.run_id or int(match[2]) != source.get('run_attempt'):
        raise RuntimeError('attempt-specific workflow label required')
    home = Path(args.sbx_home).resolve(strict=True)
    home_stat = home.stat()
    args.sbx_home = str(home)  # Creation and recovery use the same canonical instance.
    state = {'repo': REPO, 'sha': args.sha, 'runId': args.run_id,
             'runAttempt': source['run_attempt'], 'workflowSha': match[3], 'label': label[0],
             'sandboxHome': str(home), 'sandboxHomeIdentity': [home_stat.st_dev, home_stat.st_ino],
             'workflow': source['path'],
             'jobId': jobs[0]['id'], 'name': 'faravan-ci-' + uuid.uuid4().hex,
             'deadline': time.time() + 1800, 'disposed': False}
    checked_job(jobs[0], state)
    checked_workflow(source, state)
    if jobs[0].get('status') != 'queued':
        raise RuntimeError('job is not queued')
    if path.exists() and not json.loads(path.read_text()).get('disposed'):
        clean(path, args.sbx_home)
    save(path, state)
    try:
        existing = set(sandbox(args.sbx_home, 'secret', 'ls', '--global', '--quiet').splitlines())
        if not existing.issubset(SERVICES):
            raise RuntimeError('unrecognized global secret capability; refusing CI')
        sandbox(args.sbx_home, 'create', '--name', state['name'], '--cpus', '4',
                '--memory', '4g', '--skills', 'off', '--static-mcp', 'none',
                '--env', 'GH_TOKEN=', '--env', 'GITHUB_TOKEN=',
                '--deny-network', DENIED_NETWORKS, KIT, timeout=600)
        # Docker's service secrets otherwise fall back to the host's globals.
        # Sandbox-scoped inert values take precedence, including future additions
        # to the supported built-in services. Never copy or inspect a real value.
        state['shadowedServices'] = list(SERVICES)
        save(path, state)
        for service in SERVICES:
            sandbox(args.sbx_home, 'secret', 'set', service, '--sandbox', state['name'],
                    '--command', '/usr/bin/printf ci-disabled-not-a-key', '--no-verify')
        sandbox(args.sbx_home, 'policy', 'allow', 'network', '--sandbox', state['name'], ALLOWED_NETWORKS)
        inspected = json.loads(sandbox(args.sbx_home, 'inspect', state['name'], '--format', 'json'))
        if (inspected.get('host_mounts') or inspected.get('runtime_mounts') or
                inspected.get('mcp_servers') or inspected.get('image_digest') != KIT.split('@')[1]):
            raise RuntimeError('sandbox isolation preflight failed')
        # Docker Sandboxes supplies a guest-local Docker Engine. It must differ
        # from the host's engine; the socket itself is expected inside the VM.
        host_engine = invoke(['docker', 'info', '--format', '{{.ID}}']).strip()
        guest_engine = sandbox(args.sbx_home, 'exec', state['name'], 'docker', 'info', '--format', '{{.ID}}').strip()
        if not host_engine or not guest_engine or host_engine == guest_engine:
            raise RuntimeError('host Docker engine isolation not proven')
        # This runtime has no workspaces. Preflight runs before enrollment.
        canary = args.state_dir / 'unshared-host-canary'
        canary.write_text('This file must never be mounted into the guest.\n')
        sandbox(args.sbx_home, 'exec', '-i', state['name'], 'bash', '-s', '--', str(canary), str(Path.home()),
                data=BOOTSTRAP, timeout=600)
        state['preflightPassed'] = True
        save(path, state)
        # Setup can take minutes. Refuse cancellation, reruns or a changed merge
        # before asking GitHub for any worker enrollment.
        fresh = github(f'actions/runs/{args.run_id}')
        checked_run(fresh, args.sha, args.run_id)
        if fresh.get('run_attempt') != state['runAttempt']:
            raise RuntimeError('workflow attempt changed during setup')
        checked_workflow(fresh, state)
        queued = github(f"actions/jobs/{state['jobId']}")
        checked_job(queued, state)
        if queued.get('status') != 'queued':
            raise RuntimeError('reviewed job is no longer queued')
        # GitHub's own job token must pass through unchanged. A GitHub service
        # binding would replace checkout's Authorization header. Refuse any
        # global binding rather than forwarding host authority or shadowing it.
        current_services = set(sandbox(args.sbx_home, 'secret', 'ls', '--global', '--quiet').splitlines())
        if not current_services.issubset(SERVICES):
            raise RuntimeError('global credential capabilities changed during setup')
        enrollment = github('actions/runners/generate-jitconfig', 'POST',
                            {'name': state['name'], 'runner_group_id': 1,
                             'labels': [state['label']],
                             'work_folder': '_work'})
        state['runnerId'] = enrollment['runner']['id']
        save(path, state)
        if {label['name'] for label in enrollment['runner']['labels']} != {state['label']}:
            raise RuntimeError('GitHub added shared runner labels; refusing dispatch')
        install_hook = "import pathlib,sys; p=pathlib.Path('/opt/faravan-ci/job-started.sh'); p.parent.mkdir(mode=0o755,exist_ok=True); p.write_text(sys.stdin.read()); p.chmod(0o555)"
        sandbox(args.sbx_home, 'exec', '-i', state['name'], 'sudo', 'python3', '-c',
                install_hook, data=job_hook(state))
        guest = "import os,subprocess,sys; c=sys.stdin.read(); allowed={'PATH','HOME','LANG','SSL_CERT_FILE','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy','NODE_EXTRA_CA_CERTS'}; env={k:v for k,v in os.environ.items() if k in allowed}; env['ACTIONS_RUNNER_HOOK_JOB_STARTED']='/opt/faravan-ci/job-started.sh'; raise SystemExit(subprocess.call(['./run.sh','--jitconfig',c],cwd='/tmp/faravan-actions',env=env))"
        sandbox(args.sbx_home, 'exec', '-i', state['name'], 'python3', '-c', guest,
                data=enrollment['encoded_jit_config'], timeout=900)
        actual = github(f"actions/jobs/{state['jobId']}")
        checked_run(github(f'actions/runs/{args.run_id}'), args.sha, args.run_id)
        checked_job(actual, state)
        if actual.get('runner_name') != state['name'] or actual.get('runner_id') != state['runnerId']:
            raise RuntimeError('job ran on a different runner')
        if actual.get('status') != 'completed' or actual.get('conclusion') != 'success' or not actual.get('steps'):
            raise RuntimeError('native GitHub job did not pass')
        required = REQUIRED_STEPS[state['workflow']]
        tests = [step for step in actual['steps'] if step.get('name') in required]
        if (len(tests) != len(required) or {step['name'] for step in tests} != required or
                any(step.get('status') != 'completed' or step.get('conclusion') != 'success' for step in tests)):
            raise RuntimeError('required workflow step did not pass')
        # The exact completed job and explicit test completions are authoritative.
        # GitHub can still report pending status for an earlier setup step.
        if any(step.get('conclusion') not in (None, 'success') for step in actual['steps']):
            raise RuntimeError('workflow step did not pass')
        state['verifiedSuccess'] = True
        save(path, state)
        print(json.dumps({'runId': args.run_id, 'jobId': state['jobId'],
                          'head': args.sha, 'runner': state['name'], 'success': True}))
    finally:
        clean(path, args.sbx_home)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--sbx-home', required=True)
    parser.add_argument('--run-id', type=int)
    parser.add_argument('--sha')
    parser.add_argument('--cleanup', action='store_true')
    args = parser.parse_args()
    args.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = args.state_dir / 'runner.json'
    def stopped(signum, frame):
        raise RuntimeError('runner controller stopped')
    signal.signal(signal.SIGTERM, stopped)
    # All starts and external cleanup share the same durable per-repo lock.
    with (args.state_dir / 'runner.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | (fcntl.LOCK_NB if args.cleanup else 0))
        except BlockingIOError:
            return  # The live controller owns cleanup until its unit stops.
        if args.cleanup:
            clean(path, args.sbx_home)
        elif args.run_id and args.sha:
            run(args, path)
        else:
            parser.error('--run-id and --sha are required')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Fixed errors only: raw subprocess output is never interpolated above.
        print(f'Faravan CI: {error}', file=sys.stderr)
        sys.exit(1)
