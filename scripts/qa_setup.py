#!/usr/bin/env python3
"""Prepara configuración QA local y un ZIP de despliegue sin secretos."""

from __future__ import annotations

import argparse
import getpass
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from urllib.parse import quote
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent.parent
NETWORK = 'refugio-qa_qa_app'
DOMAIN_RE = re.compile(r'^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
HOST_RE = re.compile(r'^[a-zA-Z0-9.-]+$')
BUNDLE_FILES = (
    '.dockerignore', '.env.qa.example', '.env.evolution.example', 'compose.qa.yaml',
    'compose.qa.mysql-tls.yaml', 'compose.evolution.yaml',
    'Dockerfile', 'Dockerfile.webgun', 'package.json', 'package-lock.json',
    'tsconfig.json', 'tsconfig.server.json', 'vite.config.ts',
    'web/index.html', 'web/tsconfig.json', 'deploy/QA.md',
    'deploy/nginx/qa.http.conf.example', 'deploy/nginx/qa.conf.example',
    'deploy/nginx/reload-nginx.sh', 'deploy/mysql/qa_utf8mb4.sql', 'scripts/qa_setup.py',
)
BUNDLE_DIRS = ('src', 'web/src','web/public', 'drizzle')


def ask(label: str, default: str | None = None) -> str:
    suffix = f' [{default}]' if default else ''
    value = input(f'{label}{suffix}: ').strip()
    return value or (default or '')


def require(value: str, label: str) -> str:
    if not value or '\n' in value or '\r' in value:
        raise ValueError(f'{label} es obligatorio y debe ocupar una sola línea')
    return value


def gateway_ip() -> str | None:
    try:
        result = subprocess.run(['docker', 'network', 'inspect', NETWORK], check=True,
                                capture_output=True, text=True)
        network = json.loads(result.stdout)[0]
        value = network['IPAM']['Config'][0]['Gateway']
        return value if ipaddress.ip_address(value).version == 4 else None
    except (OSError, subprocess.CalledProcessError, KeyError, IndexError, ValueError):
        return None


def write_private(path: Path, content: str) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as file:
            file.write(content)
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def render_nginx(template: str, domain: str, allowed: list[str], host_port: int) -> str:
    rendered = template.replace('qa.example.com', domain)
    rendered = rendered.replace('allow 192.0.2.0/24;', '\n    '.join(f'allow {cidr};' for cidr in allowed))
    return rendered.replace('127.0.0.1:3000', f'127.0.0.1:{host_port}')


def configure() -> None:
    targets = [ROOT / '.env.qa', ROOT / '.env.evolution',
               ROOT / 'deploy/nginx/qa.http.conf', ROOT / 'deploy/nginx/qa.conf']
    existing = [str(path.relative_to(ROOT)) for path in targets if path.exists()]
    if existing:
        raise FileExistsError('Ya existen archivos de configuración; no se sobrescriben: ' + ', '.join(existing))
    if not sys.stdin.isatty():
        raise RuntimeError('configure requiere una terminal interactiva para leer las claves sin mostrarlas')

    domain = require(ask('Dominio público QA (para Certbot)'), 'Dominio QA').lower()
    if not DOMAIN_RE.fullmatch(domain):
        raise ValueError('El dominio QA debe ser un nombre DNS completo válido')
    cidrs_raw = require(ask('IP/CIDR autorizados para QA, separados por coma'), 'Redes QA')
    networks = [ipaddress.ip_network(item.strip(), strict=False) for item in cidrs_raw.split(',')]
    if any(network.prefixlen == 0 for network in networks):
        raise ValueError('No se permite autorizar toda Internet como red QA')
    allowed = [str(network) for network in networks]
    if len(allowed) > 20:
        raise ValueError('Máximo 20 redes o IPs autorizadas')
    host_port = int(ask('Puerto local de la app para Nginx', '3000'))
    if not 1 <= host_port <= 65535:
        raise ValueError('Puerto local de la app inválido')

    db_host = require(ask('Host DNS/IP de MySQL en servidor 2'), 'Host MySQL')
    if not HOST_RE.fullmatch(db_host):
        raise ValueError('Host MySQL inválido; usa un nombre DNS o IPv4')
    db_port = int(ask('Puerto MySQL', '3306'))
    if not 1 <= db_port <= 65535:
        raise ValueError('Puerto MySQL inválido')
    db_name = require(ask('Nombre de base QA', 'refugio'), 'Base QA')
    db_user = require(ask('Usuario MySQL exclusivo de QA', 'refugio'), 'Usuario MySQL')
    db_password = require(getpass.getpass('Contraseña del usuario MySQL ya creado en servidor 2: '), 'Contraseña MySQL')
    ca_answer = ask('Ruta al CA de MySQL (Enter si MySQL de QA no usa TLS)')
    ca_file = Path(ca_answer) if ca_answer else None
    if ca_file:
        if not ca_file.is_absolute() or not ca_file.is_file() or ':' in str(ca_file):
            raise ValueError('La ruta del CA debe ser absoluta, existir como archivo y no contener dos puntos')
        if not os.access(ca_file, os.R_OK):
            raise ValueError('El certificado CA no es legible')
    openai_key = getpass.getpass('OpenAI API key (opcional; Enter para omitir): ').strip()
    if '\n' in openai_key or '\r' in openai_key:
        raise ValueError('OpenAI API key inválida')

    url = f'mysql://{quote(db_user, safe="")}:{quote(db_password, safe="")}@{db_host}:{db_port}/{quote(db_name, safe="")}'
    proxy_ip = gateway_ip() or '127.0.0.1'  # Valor seguro hasta crear la red Docker.
    qa_lines = [
        '# Generado por scripts/qa_setup.py; no versionar ni incluir en el ZIP.',
        f'DATABASE_URL={url}', f'DATABASE_SSL={"true" if ca_file else "false"}',
        f'SESSION_SECRET={secrets.token_hex(32)}', f'TRUSTED_PROXY_IP={proxy_ip}',
        f'QA_HOST_PORT={host_port}',
        'WHATSAPP_MODE=evolution', 'ALLOW_SIMULATION_WHATSAPP=true',
        'OPENAI_MODEL=gpt-6-luna', 'WEBGUN_REGISTRATION_MODE=off',
        'WEBGUN_RECHARGE_MODE=off', 'WEBGUN_WITHDRAWAL_MODE=off',
    ]
    if ca_file:
        qa_lines.append(f'MYSQL_CA_HOST_FILE={ca_file}')
    if openai_key:
        qa_lines.append(f'OPENAI_API_KEY={openai_key}')
    evolution_lines = [
        '# Generado por scripts/qa_setup.py; no versionar ni incluir en el ZIP.',
        f'EVOLUTION_DB_PASSWORD={secrets.token_hex(32)}',
        f'EVOLUTION_AUTH_KEY={secrets.token_hex(32)}',
        f'EVOLUTION_WEBHOOK_SECRET={secrets.token_hex(32)}',
        'EVOLUTION_SERVER_URL=http://localhost:8080',
        'EVOLUTION_INSTANCE=refugio',
    ]
    http_template = (ROOT / 'deploy/nginx/qa.http.conf.example').read_text(encoding='utf-8')
    https_template = (ROOT / 'deploy/nginx/qa.conf.example').read_text(encoding='utf-8')
    os.umask(0o077)
    created: list[Path] = []
    try:
        for path, content in (
            (targets[0], '\n'.join(qa_lines) + '\n'),
            (targets[1], '\n'.join(evolution_lines) + '\n'),
            (targets[2], render_nginx(http_template, domain, allowed, host_port)),
            (targets[3], render_nginx(https_template, domain, allowed, host_port)),
        ):
            write_private(path, content)
            created.append(path)
    except BaseException:
        for path in created:
            path.unlink(missing_ok=True)
        raise
    print('Configuración creada: .env.qa, .env.evolution y dos archivos Nginx en deploy/nginx/.')
    if proxy_ip == '127.0.0.1':
        print('Cuando exista la red Docker, ejecuta: python3 scripts/qa_setup.py proxy-ip')
    if ca_file:
        print('Para MySQL con TLS, añade -f compose.qa.mysql-tls.yaml a todos los comandos Compose.')
    print('Instala primero qa.http.conf para Certbot; qa.conf se instala después del certificado.')


def update_proxy_ip() -> None:
    path = ROOT / '.env.qa'
    if not path.is_file():
        raise FileNotFoundError('Falta .env.qa; ejecuta configure primero')
    value = gateway_ip()
    if not value:
        raise RuntimeError(f'No se pudo leer el gateway de {NETWORK}; levanta Evolution primero')
    content = path.read_text(encoding='utf-8')
    updated, count = re.subn(r'^TRUSTED_PROXY_IP=.*$', f'TRUSTED_PROXY_IP={value}', content, flags=re.MULTILINE)
    if count != 1:
        raise RuntimeError('TRUSTED_PROXY_IP ausente o duplicado en .env.qa')
    temporary = path.with_suffix('.qa.tmp')
    try:
        write_private(temporary, updated)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    print(f'TRUSTED_PROXY_IP actualizado desde {NETWORK}: {value}')


def bundle() -> None:
    branch = subprocess.run(['git', 'branch', '--show-current'], cwd=ROOT,
                            capture_output=True, text=True, check=True).stdout.strip()
    if branch != 'qa':
        raise RuntimeError(f'El ZIP de QA debe crearse desde la rama qa; rama actual: {branch or "desconocida"}')
    status = subprocess.run(['git', 'status', '--porcelain'], cwd=ROOT,
                            capture_output=True, text=True, check=True).stdout.strip()
    if status:
        raise RuntimeError('Confirma o descarta los cambios antes de crear el ZIP de QA')
    commit = subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=ROOT,
                            capture_output=True, text=True, check=True).stdout.strip()
    files = [ROOT / name for name in BUNDLE_FILES]
    tracked = subprocess.run(['git', 'ls-files', '-z', '--', *BUNDLE_DIRS], cwd=ROOT,
                             capture_output=True, check=True).stdout
    files.extend(ROOT / name.decode() for name in tracked.split(b'\0') if name)
    for path in files:
        if not path.is_file() or path.is_symlink():
            raise RuntimeError(f'Archivo requerido ausente o enlace simbólico: {path}')
    destination = ROOT / f'refugio-qa-{commit}.zip'
    if destination.exists():
        raise FileExistsError(f'El ZIP ya existe: {destination}')
    with ZipFile(destination, 'w', ZIP_DEFLATED, compresslevel=9) as archive:
        for path in sorted(files):
            archive.write(path, Path('refugio-qa') / path.relative_to(ROOT))
    digest = hashlib.sha256(destination.read_bytes()).hexdigest()
    print(f'ZIP: {destination}')
    print(f'SHA256: {digest}')
    print(f'Archivos: {len(files)}. No se incluyen .env.qa, .env.evolution, claves ni certificados.')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('configure', 'proxy-ip', 'bundle'))
    action = parser.parse_args().action
    try:
        {'configure': configure, 'proxy-ip': update_proxy_ip, 'bundle': bundle}[action]()
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f'Error: {error}', file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == '__main__':
    main()
