'use strict';
const { execFileSync } = require('node:child_process');
const { createPrivateKey, X509Certificate } = require('node:crypto');
const { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { isIPv4 } = require('node:net');
const os = require('node:os');
const { join } = require('node:path');

function ensureLanCert(ip) {
  if (!isIPv4(ip)) return null;

  const directory = join(os.homedir(), '.pocketpad');
  const keyPath = join(directory, 'tls-' + ip + '.key');
  const certPath = join(directory, 'tls-' + ip + '.crt');
  try {
    const key = readFileSync(keyPath);
    const cert = readFileSync(certPath);
    const certificate = new X509Certificate(cert);
    if (Date.parse(certificate.validFrom) <= Date.now() &&
        Date.parse(certificate.validTo) > Date.now() &&
        certificate.checkIP(ip) && certificate.checkPrivateKey(createPrivateKey(key))) {
      return { key, cert, keyPath, certPath };
    }
  } catch {
    // Missing or invalid cache entries are regenerated below.
  }

  let temporary;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    temporary = mkdtempSync(join(directory, 'tls-'));
    const keyFile = join(temporary, 'key.pem');
    const certFile = join(temporary, 'cert.pem');
    const config = join(temporary, 'openssl.cnf');
    writeFileSync(config, [
      '[req]', 'distinguished_name = dn', 'prompt = no', 'x509_extensions = lan',
      '[dn]', 'CN = ' + ip, '[lan]', 'subjectAltName = IP:' + ip, '',
    ].join('\n'));
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '365',
      '-config', config,
      '-keyout', keyFile, '-out', certFile,
    ], { timeout: 10000, stdio: 'ignore' });
    const key = readFileSync(keyFile);
    const cert = readFileSync(certFile);
    renameSync(keyFile, keyPath);
    renameSync(certFile, certPath);
    return { key, cert, keyPath, certPath };
  } catch {
    return null;
  } finally {
    if (temporary) {
      try { rmSync(temporary, { recursive: true, force: true }); } catch {}
    }
  }
}

module.exports = { ensureLanCert };
