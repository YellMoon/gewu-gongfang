#!/usr/bin/env python3
"""Check study locations by default. Only --apply changes the live Nginx site."""
import argparse
from contextlib import closing, redirect_stdout
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import secrets
import shlex

LIVE_PATH = '/etc/nginx/sites-enabled/education-platform'
BACKUPS = '/root/scheduling-backups/nginx'
ROUTES = ('study/', 'api/business/study/')
PREFIX = '/cloud-business/'
DIRECTIVES = (
    'access_log off;', 'client_max_body_size 96m;', 'client_body_timeout 300s;',
    'proxy_http_version 1.1;', 'proxy_request_buffering off;', 'proxy_buffering off;',
    'proxy_max_temp_file_size 0;', 'proxy_cache off;', 'proxy_send_timeout 600s;',
    'proxy_read_timeout 600s;',
)
LOCATION = re.compile(
    r'^(?P<indent>[ \t]*)location[ \t]+/cloud-business/[ \t]*\{(?P<body>[^{}]*?)\n(?P=indent)\}',
    re.MULTILINE,
)
STUDY_LOCATION = re.compile(
    r'^[ \t]*location\s+(?:\^~\s+|=\s+)?/cloud-business/(?:study|api/business/study|internal/study)(?:/|\s)',
    re.MULTILINE,
)


def study_locations(match):
    indent, body = match.group('indent', 'body')
    upstreams = re.findall(r'^\s*proxy_pass\s+(\S+?)\s*;', body, re.MULTILINE)
    if len(upstreams) != 1 or not re.fullmatch(r'http://(?:127\.0\.0\.1|172\.18\.0\.1):3002/', upstreams[0]):
        raise ValueError('STUDY_NGINX_UNEXPECTED_UPSTREAM')
    # A more specific location must not accidentally bypass existing guards.
    if re.search(r'^\s*(?:allow|deny|auth_\w+|satisfy|limit_\w+|include|return|rewrite)\s', body, re.MULTILINE):
        raise ValueError('STUDY_NGINX_REVIEW_EXISTING_GUARDS')
    headers = re.findall(r'^\s*(proxy_set_header[ \t]+[^;\n]+;)', body, re.MULTILINE)
    lines = [
        'location ^~ /cloud-business/internal/study/ {',
        '    access_log off;',
        '    return 404;',
        '}',
    ]
    for route in ROUTES:
        lines.append('location ^~ ' + PREFIX + route + ' {')
        lines.extend('    ' + line for line in DIRECTIVES)
        lines.append('    proxy_pass ' + upstreams[0] + route + ';')
        lines.extend('    ' + h for h in headers)
        lines.append('}')
    return ''.join(indent + line + '\n' for line in lines)


def patch_nginx_config(source):
    locations = list(LOCATION.finditer(source))
    if not locations:
        raise ValueError('STUDY_NGINX_CLOUD_LOCATION_MISSING')
    count = len(STUDY_LOCATION.findall(source))
    if count:
        if count != 3 * len(locations) or not all(
            source[:m.start()].endswith(study_locations(m)) for m in locations
        ):
            raise ValueError('STUDY_NGINX_CONFIG_DRIFT')
        return source
    return LOCATION.sub(lambda m: study_locations(m) + m.group(0), source)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(sftp, target):
    with sftp.open(target, 'rb') as f:
        return f.read()


def replace(sftp, run, target, previous, content):
    # Resolve /sites-enabled/ symlinks before atomically replacing their target.
    filename = str(PurePosixPath(target).with_name('.study-' + secrets.token_hex(12)))
    run('cp -p -- ' + shlex.quote(target) + ' ' + shlex.quote(filename))
    try:
        with sftp.open(filename, 'wb') as stream:
            stream.write(content)
        if read(sftp, filename) != content or read(sftp, target) != previous:
            raise ValueError('STUDY_NGINX_CONCURRENT_CHANGE')
        sftp.posix_rename(filename, target)
    except BaseException:
        try:
            sftp.remove(filename)
        except OSError:
            pass
        raise


def check(source):
    updated = patch_nginx_config(source.decode('utf-8')).encode('utf-8')
    if patch_nginx_config(updated.decode('utf-8')).encode('utf-8') != updated:
        raise ValueError('STUDY_NGINX_NOT_IDEMPOTENT')
    return updated, {
        'mode': 'dry-run', 'changed': False, 'needsUpdate': updated != source,
        'beforeSha256': digest(source), 'targetSha256': digest(updated),
        'cloudLocations': len(LOCATION.findall(source.decode('utf-8'))),
    }


def deploy_site(sftp, run, apply=False):
    target = sftp.normalize(LIVE_PATH)
    if not re.fullmatch(r'/etc/nginx/sites-(?:available|enabled)/[a-zA-Z0-9_.-]+', target):
        raise ValueError('STUDY_NGINX_UNEXPECTED_SITE_PATH')
    source = read(sftp, target)
    updated, report = check(source)
    if not apply:
        return report
    report['mode'] = 'apply'
    if updated != source:
        backup = BACKUPS + '/study-before-' + digest(source) + '.conf'
        run("for p in /etc/nginx /root; do test \"$(df -Pk \"$p\" | awk 'NR==2{print $4}')\" -ge 16384 || exit 1; done")
        run('install -d -m 700 ' + BACKUPS + ' && cp -np -- ' + shlex.quote(target) + ' ' + backup)
        if read(sftp, backup) != source:
            raise ValueError('STUDY_NGINX_BACKUP_INVALID')
        report['backup'] = backup
        replace(sftp, run, target, source, updated)
    try:
        if read(sftp, target) != updated:
            raise ValueError('STUDY_NGINX_READBACK_FAILED')
        run('nginx -t' + (' && systemctl reload nginx' if updated != source else ''))
        run('curl -fsS --max-time 15 https://physicsedu.xyz/cloud-business/api/health >/dev/null')
        run('test "$(curl -sS --max-time 15 -o /dev/null -w \'%{http_code}\' '
            'https://physicsedu.xyz/cloud-business/internal/study/nas-verify)" = 404')
    except BaseException:
        if updated != source:
            replace(sftp, run, target, updated, source)
            run('nginx -t && systemctl reload nginx')
        raise
    report.update(changed=updated != source, needsUpdate=False)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--apply', action='store_true', help='Back up, install, reload and verify')
    modes.add_argument('--source', type=Path, help='Offline dry run with local Nginx site file')
    modes.add_argument('--dry-run', action='store_true', help='Read-only check of the live config (default)')
    parser.add_argument('--evidence-root', type=Path)
    args = parser.parse_args()
    if args.source:
        _, result = check(args.source.read_bytes())
    else:
        import deploy
        with redirect_stdout(io.StringIO()), closing(deploy.connect()) as ssh, closing(ssh.open_sftp()) as sftp:
            result = deploy_site(sftp, lambda command: deploy.run(ssh, command, timeout=35), args.apply)
    result['ok'] = True
    if args.evidence_root:
        args.evidence_root.mkdir(parents=True, exist_ok=True)
        out = args.evidence_root / ('nginx-study-' + result['mode'] + '.json')
        out.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
