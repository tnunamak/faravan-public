import importlib.util
import json
from pathlib import Path
import tempfile
import subprocess
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('runner', Path(__file__).with_name('sandbox-runner.py'))
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class RunnerBoundaryTests(unittest.TestCase):
    def test_preflight_checks_the_actual_host_home_before_enrollment(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder) / 'host home'
            home.mkdir()
            canary = Path(folder) / 'unshared'
            script = runner.BOOTSTRAP.split('mkdir -p /tmp/faravan-actions')[0]
            def check():
                return subprocess.run(['bash', '-s', '--', str(canary), str(home)],
                                      input=script, text=True, capture_output=True).returncode
            self.assertEqual(check(), 0)
            (home / '.ssh').mkdir()
            self.assertNotEqual(check(), 0, 'host SSH directory must fail preflight')
            (home / '.ssh').rmdir()
            (home / '.config' / 'gh').mkdir(parents=True)
            self.assertNotEqual(check(), 0, 'host GitHub directory must fail preflight')

    def test_only_pinned_workflow_run_is_accepted(self):
        run = {'id': 5, 'head_sha': 'a' * 40, 'path': runner.WORKFLOW,
               'head_repository': {'full_name': runner.REPO}, 'event': 'pull_request'}
        runner.checked_run(run, 'a' * 40, 5)
        for changed in ({'id': 6}, {'head_sha': 'b' * 40}, {'path': 'other.yml'},
                        {'head_repository': {'full_name': 'other/repo'}}, {'event': 'pull_request_target'}):
            with self.assertRaises(RuntimeError):
                runner.checked_run({**run, **changed}, 'a' * 40, 5)

    def test_static_label_or_another_run_cannot_claim(self):
        label = 'faravan-ci-5-2-' + 'a' * 40
        state = {'runId': 5, 'runAttempt': 2, 'label': label}
        runner.checked_job({'name': 'lending-journey', 'labels': [label], 'run_attempt': 2}, state)
        for labels in (['self-hosted'], [label, 'linux'], ['faravan-ci-5-1-' + 'a' * 40]):
            with self.assertRaises(RuntimeError):
                runner.checked_job({'name': 'lending-journey', 'labels': labels, 'run_attempt': 2}, state)
        with self.assertRaises(RuntimeError):
            runner.checked_job({'name': 'lending-journey', 'labels': [label], 'run_attempt': 3}, state)

    def test_cleanup_reconciles_lost_creation_replies_and_keeps_foreign_resources(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'runner.json'
            name = 'faravan-ci-' + 'a' * 32
            stat = Path(folder).stat()
            runner.save(path, {'repo': runner.REPO, 'name': name, 'disposed': False,
                              'sandboxHome': folder, 'sandboxHomeIdentity': [stat.st_dev, stat.st_ino]})
            sandboxes = [{'name': name}, {'name': 'foreign'}]
            registrations = [{'id': 1, 'name': name}, {'id': 2, 'name': 'foreign'}]
            def sbx(home, *args):
                self.assertEqual(home, folder)  # Current run.env may point elsewhere.
                if args[0] == 'ls':
                    return json.dumps(sandboxes)
                if args[0] == 'rm':
                    self.assertEqual(args, ('rm', '--force', name))
                    sandboxes[:] = [r for r in sandboxes if r['name'] != name]
                else:
                    self.assertEqual(args, ('stop', name))
            def gh(path, method='GET', body=None):
                if method == 'DELETE':
                    self.assertEqual(path, 'actions/runners/1')
                    registrations[:] = [r for r in registrations if r['id'] != 1]
                return {'runners': registrations}
            with patch.object(runner, 'sandbox', sbx), patch.object(runner, 'github', gh):
                runner.clean(path, '/unused')
                runner.clean(path, '/unused')
            self.assertTrue(json.loads(path.read_text())['disposed'])
            self.assertEqual(sandboxes, [{'name': 'foreign'}])
            self.assertEqual(registrations, [{'id': 2, 'name': 'foreign'}])

    def test_cleanup_accepts_an_old_scoped_github_binding_without_touching_global_setup(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'runner.json'
            name = 'faravan-ci-' + 'c' * 32
            identity = Path(folder).stat()
            runner.save(path, {'repo': runner.REPO, 'name': name, 'disposed': False,
                              'sandboxHome': folder, 'sandboxHomeIdentity': [identity.st_dev, identity.st_ino],
                              'shadowedServices': ['github']})
            registrations = [{'id': 1, 'name': name}, {'id': 2, 'name': 'foreign'}]
            def gh(path, method='GET', body=None):
                if method == 'DELETE':
                    self.assertEqual(path, 'actions/runners/1')
                    registrations.pop(0)
                return {'runners': registrations}
            with patch.object(runner, 'sandbox', side_effect=['[]', '[]', '']) as sbx, patch.object(runner, 'github', gh):
                runner.clean(path, '/unused')
            self.assertTrue(json.loads(path.read_text())['disposed'])
            self.assertEqual(registrations, [{'id': 2, 'name': 'foreign'}])
            self.assertEqual(sbx.call_args.args, (folder, 'secret', 'ls', '--sandbox', name, '--quiet'))
            self.assertNotIn('github', runner.SERVICES)

    def test_successful_job_requires_test_evidence_even_with_a_partial_setup_timeline(self):
        sha = 'a' * 40
        label = 'faravan-ci-5-2-' + sha
        name = 'faravan-ci-' + 'b' * 32
        source = {'id': 5, 'head_sha': sha, 'path': runner.WORKFLOW,
                  'head_repository': {'full_name': runner.REPO}, 'event': 'push', 'run_attempt': 2}
        queued = {'id': 6, 'name': 'lending-journey', 'labels': [label], 'run_attempt': 2, 'status': 'queued'}
        python = {'name': "Run python3 -m unittest discover -s scripts/ci -p 'test_*.py' -v",
                  'status': 'completed', 'conclusion': 'success'}
        journey = {'name': 'Run node --test --test-reporter=tap --test-force-exit tests/journey-lending-walk.test.mjs',
                   'status': 'completed', 'conclusion': 'success'}
        setup = {'name': 'Run actions/checkout@v4', 'status': 'in_progress', 'conclusion': None}
        for steps, expected_error in (
                ([python, journey, setup], None),
                ([python, setup], 'required workflow step'),
                ([python, {**journey, 'status': 'in_progress', 'conclusion': None}], 'required workflow step'),
                ([python, {**journey, 'conclusion': 'failure'}], 'required workflow step'),
                ([python, journey, {**setup, 'conclusion': 'failure'}], 'workflow step did not pass')):
            with self.subTest(expected=expected_error, steps=steps), tempfile.TemporaryDirectory() as folder:
                args = SimpleNamespace(sha=sha, run_id=5, sbx_home=folder, state_dir=Path(folder))
                path = args.state_dir / 'runner.json'
                finished = {**queued, 'status': 'completed', 'conclusion': 'success', 'steps': steps,
                            'runner_name': name, 'runner_id': 7}
                enrollment = {'runner': {'id': 7, 'labels': [{'name': label}]}, 'encoded_jit_config': 'fixture'}
                replies = [source, {'jobs': [queued]}, source, queued, enrollment, finished, source]
                def sbx(home, *args, **kwargs):
                    if args[0] == 'inspect':
                        return json.dumps({'image_digest': runner.KIT.split('@')[1]})
                    return 'synthetic guest engine' if args[0] == 'exec' else ''
                with patch.object(runner, 'github', side_effect=replies), patch.object(runner, 'sandbox', sbx), \
                        patch.object(runner, 'checked_workflow'), patch.object(runner, 'clean'), \
                        patch.object(runner, 'invoke', return_value='synthetic host engine'), \
                        patch.object(runner.uuid, 'uuid4', return_value=SimpleNamespace(hex='b' * 32)):
                    if expected_error is None:
                        runner.run(args, path)
                        self.assertTrue(json.loads(path.read_text())['verifiedSuccess'])
                    else:
                        with self.assertRaisesRegex(RuntimeError, expected_error):
                            runner.run(args, path)
                        self.assertNotIn('verifiedSuccess', json.loads(path.read_text()))

    def test_failed_disposal_stays_in_journal(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'runner.json'
            name = 'faravan-ci-' + 'b' * 32
            stat = Path(folder).stat()
            runner.save(path, {'repo': runner.REPO, 'name': name, 'disposed': False,
                              'sandboxHome': folder, 'sandboxHomeIdentity': [stat.st_dev, stat.st_ino]})
            with patch.object(runner, 'sandbox', side_effect=RuntimeError('transport failed')):
                with self.assertRaises(RuntimeError):
                    runner.clean(path, '/unused')
            self.assertFalse(json.loads(path.read_text())['disposed'])

    def test_changed_workflow_blob_is_not_approved_by_checkout_sha(self):
        state = {'sha': 'a' * 40, 'workflowSha': 'b' * 40, 'workflow': runner.WORKFLOW}
        source = {'event': 'pull_request', 'pull_requests': [{'number': 526}]}
        replies = [{'object': {'sha': 'b' * 40}}, {'parents': [{'sha': 'a' * 40}]},
                   {'sha': 'approved-blob'}, {'sha': 'different-workflow-blob'}]
        with patch.object(runner, 'github', side_effect=replies):
            with self.assertRaisesRegex(RuntimeError, 'workflow definition differs'):
                runner.checked_workflow(source, state)

    def test_ci_manual_dispatch_remains_supported(self):
        run = {'id': 5, 'head_sha': 'a' * 40, 'path': '.github/workflows/ci.yml',
               'head_repository': {'full_name': runner.REPO}, 'event': 'workflow_dispatch'}
        runner.checked_run(run, 'a' * 40, 5)

    def test_pre_job_hook_rejects_wrong_job_before_steps(self):
        state = {'runId': 5, 'runAttempt': 2, 'workflow': runner.WORKFLOW,
                 'workflowSha': 'a' * 40}
        script = runner.job_hook(state)
        expected = {'GITHUB_REPOSITORY': runner.REPO, 'GITHUB_RUN_ID': '5',
                    'GITHUB_RUN_ATTEMPT': '2', 'GITHUB_JOB': 'lending-journey',
                    'GITHUB_WORKFLOW_SHA': 'a' * 40}
        self.assertEqual(subprocess.run(['/bin/sh', '-c', script], env=expected).returncode, 0)
        for key in expected:
            wrong = {**expected, key: 'wrong'}
            with tempfile.TemporaryDirectory() as directory:
                marker = str(Path(directory) / 'always-step-ran')
                # Model the pinned runner's failure behavior: later always()
                # steps are still considered after a failed hook returns.
                worker = ('import subprocess; from pathlib import Path; '
                          f'subprocess.run(["/bin/sh", "-c", {script!r}], env={wrong!r}); '
                          f'Path({marker!r}).write_text("unsafe later step")')
                completed = subprocess.run([sys.executable, '-c', worker], timeout=5)
                self.assertNotEqual(completed.returncode, 0)
                self.assertFalse(Path(marker).exists())


if __name__ == '__main__':
    unittest.main()
