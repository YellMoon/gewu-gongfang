import io
from pathlib import Path
import shlex
import unittest

import deploy_nginx_study as study

FIXTURE = (Path(__file__).parent / 'nginx-scheduling.conf').read_text(encoding='utf-8')
SITE = '/etc/nginx/sites-available/education-platform'


class Gateway:
    """Temporary in-memory Nginx site and SFTP filesystem."""
    def __init__(self):
        self.files = {SITE: FIXTURE.encode('utf-8')}
        self.commands = []
        self.fail = False

    def normalize(self, remote):
        assert remote == study.LIVE_PATH
        return SITE

    def open(self, name, mode):
        if mode == 'rb':
            return io.BytesIO(self.files[name])
        parent = self

        class Temp(io.BytesIO):
            def close(self):
                if not self.closed:
                    parent.files[name] = self.getvalue()
                super().close()
        return Temp()

    def posix_rename(self, old, new):
        self.files[new] = self.files.pop(old)

    def remove(self, name):
        del self.files[name]

    def run(self, command):
        self.commands.append(command)
        if 'cp -' in command:
            before, after = shlex.split(command)[-2:]
            self.files.setdefault(after, self.files[before])
        if self.fail and 'api/health' in command:
            raise RuntimeError('health failed')


class StudyProxyTests(unittest.TestCase):
    def test_scoped_prefixes_and_preserved_cloud_paths(self):
        existing = FIXTURE.replace('        location /cloud-business/ {', (
            '        location ^~ /cloud-business/api/storage-agent/finance-archives/ {\n'
            '            proxy_pass http://127.0.0.1:3002/api/storage-agent/finance-archives/;\n'
            '        }\n'
            '        location /cloud-business/ {'
        ))
        patched = study.patch_nginx_config(existing)
        self.assertEqual(study.patch_nginx_config(patched), patched)
        self.assertEqual(patched.count('access_log off;'), 3)
        self.assertIn('/cloud-business/internal/study/ {', patched)
        self.assertIn('return 404;', patched)
        for directive in ['proxy_request_buffering off;', 'proxy_read_timeout 600s;', 'proxy_cache off;']:
            self.assertEqual(patched.count(directive), 2)
        for route in study.ROUTES:
            self.assertIn('proxy_pass http://172.18.0.1:3002/' + route + ';', patched)
        self.assertEqual(patched.count('proxy_set_header X-Forwarded-For'), existing.count('proxy_set_header X-Forwarded-For') + 2)
        self.assertEqual(patched.replace(study.study_locations(study.LOCATION.search(existing)), ''), existing)

    def test_multiple_servers_and_drift(self):
        config = FIXTURE + FIXTURE.replace('172.18.0.1', '127.0.0.1')
        patched = study.patch_nginx_config(config)
        self.assertEqual(patched.count('proxy_send_timeout 600s;'), 4)
        self.assertEqual(study.patch_nginx_config(patched), patched)
        for unexpected in [
            'server {}',
            FIXTURE.replace('172.18.0.1', 'unexpected.example'),
            FIXTURE.replace('location /cloud-business/ {', 'location /cloud-business/ {\n            deny all;'),
            patched.replace('proxy_cache off;', 'proxy_cache default;', 1),
            FIXTURE + 'location ^~ /cloud-business/study/ { return 500; }',
        ]:
            with self.assertRaises(ValueError):
                study.patch_nginx_config(unexpected)

    def test_check_does_not_write_or_run_commands(self):
        host = Gateway()
        before = host.files.copy()
        report = study.deploy_site(host, host.run)
        self.assertTrue(report['needsUpdate'])
        self.assertFalse(report['changed'])
        self.assertEqual(host.commands, [])
        self.assertEqual(before, host.files)

    def test_backup_reload_and_second_run(self):
        host = Gateway()
        report = study.deploy_site(host, host.run, apply=True)
        self.assertTrue(report['changed'])
        self.assertEqual(host.files[report['backup']], FIXTURE.encode('utf-8'))
        expected = study.patch_nginx_config(FIXTURE).encode('utf-8')
        self.assertEqual(host.files[SITE], expected)
        report = study.deploy_site(host, host.run, apply=True)
        self.assertFalse(report['changed'])
        self.assertEqual(len(host.files), 2)
        self.assertEqual(host.commands.count('nginx -t && systemctl reload nginx'), 1)

    def test_health_failure_restores_config_and_reloads(self):
        host = Gateway()
        host.fail = True
        with self.assertRaises(RuntimeError):
            study.deploy_site(host, host.run, apply=True)
        self.assertEqual(host.files[SITE], FIXTURE.encode('utf-8'))
        self.assertEqual(host.commands.count('nginx -t && systemctl reload nginx'), 2)


if __name__ == '__main__':
    unittest.main()
