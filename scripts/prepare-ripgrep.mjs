import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const ripgrepVersion = '15.2.0';
const pcreLicenseUrl = 'https://raw.githubusercontent.com/PCRE2Project/pcre2/pcre2-10.45/LICENCE.md';
const pcreLicenseSha = '9cf7ac6976099a1d856826d3ef1b093bd6b84489dc6100628ac79e740cf9885a';
const targets = {
  'aarch64-apple-darwin': {
    archive: '3750b2e93f37e0c692657da574d7019a101c0084da05a790c83fd335bad973e4',
    binary: 'a326a1fb48074202e9ad41e4cd1e389eeea372c8c6f7d7e80da81176d5d9430e',
    license: '0f96a83840e146e43c0ec96a22ec1f392e0680e6c1226e6f3ba87e0740af850f',
  },
};

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function matches(path, expected) {
  try { return sha256(await readFile(path)) === expected; }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function run(program, args, options = {}) {
  const result = spawnSync(program, args, { timeout: 65_000, maxBuffer: 8 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not prepare ripgrep (${program}): ${result.stderr.toString().trim()}`);
  }
  return result.stdout;
}

async function downloadVerified(url, path, digest) {
  run('/usr/bin/curl', ['--proto', '=https', '--proto-redir', '=https', '-fLsS', '--max-time', '60', url, '-o', path]);
  if (!await matches(path, digest)) throw new Error(`Checksum does not match the pinned ripgrep distribution file: ${url}`);
}

export async function prepareRipgrep({ binaries, generated, triple }) {
  const expected = targets[triple];
  if (!expected) throw new Error(`No verified ripgrep asset for ${triple}`);
  const path = join(binaries, `picket-rg-${triple}`);
  const license = join(generated, 'RIPGREP-LICENSE.txt');
  const pcreLicense = join(generated, 'RIPGREP-PCRE2-LICENSE.txt');
  const haveBinary = await matches(path, expected.binary) && await matches(license, expected.license);
  const havePcreLicense = await matches(pcreLicense, pcreLicenseSha);
  if (haveBinary && havePcreLicense) {
    await chmod(path, 0o755);
    return;
  }

  const scratch = await mkdtemp(join(binaries, 'ripgrep-'));
  try {
    if (!haveBinary) {
      const base = `ripgrep-${ripgrepVersion}-${triple}`;
      const archive = join(scratch, `${base}.tar.gz`);
      await downloadVerified(`https://github.com/BurntSushi/ripgrep/releases/download/${ripgrepVersion}/${base}.tar.gz`, archive, expected.archive);
      run('/usr/bin/tar', ['-xzf', archive, '-C', scratch, `${base}/rg`, `${base}/LICENSE-MIT`]);
      const executable = join(scratch, base, 'rg');
      const licenseSource = join(scratch, base, 'LICENSE-MIT');
      if (!await matches(executable, expected.binary) || !await matches(licenseSource, expected.license)) {
        throw new Error('Extracted ripgrep binary or license does not match the pinned asset');
      }
      await copyFile(licenseSource, license);
      await rename(executable, path);
    }
    if (!havePcreLicense) {
      const notice = join(scratch, 'PCRE2-LICENCE.md');
      await downloadVerified(pcreLicenseUrl, notice, pcreLicenseSha);
      await copyFile(notice, pcreLicense);
    }
    await chmod(path, 0o755);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
