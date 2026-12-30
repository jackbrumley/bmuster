/**
 * The shared library Node needs that a minimal Linux does not have (SPEC-SERVER-INSTALL I18):
 * nodejs.org's Linux builds link to libatomic.so.1, so the release carries it in node/lib/ and the
 * launcher points Node there. It comes from Debian 12's packages (it needs glibc 2.17 at most),
 * pinned by SHA-256 and fetched from Debian's permanent archive, which names files by their SHA-1.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type DebianPackage = { name: string; sha1: string; sha256: string };

/** The library's package, and the one holding the licence the first only links to. */
type LibraryPackages = { triplet: string; library: DebianPackage; licence: DebianPackage };

export const LIBATOMIC = {
	'linux-x64': {
		triplet: 'x86_64-linux-gnu',
		library: {
			name: 'libatomic1_12.2.0-14+deb12u1_amd64.deb',
			sha1: '51df84ebc749ee14542a77b065bede43edbc3cd0',
			sha256: 'fbd4e154a6b444229ea002cc209df099209c0adc09102e5fd21239a3d2b55e2d'
		},
		licence: {
			name: 'gcc-12-base_12.2.0-14+deb12u1_amd64.deb',
			sha1: '715f9e66f5f45930246f5881c6dfe75ab8c6f32c',
			sha256: '1896a2aacf4ad681ff5eacc24a5b0ca4d5d9c9b9c9e4b6de5197bc1e116ea619'
		}
	},
	'linux-arm64': {
		triplet: 'aarch64-linux-gnu',
		library: {
			name: 'libatomic1_12.2.0-14+deb12u1_arm64.deb',
			sha1: '8305bb913b3f823413cb7b2bb350271a6e994d82',
			sha256: '1693aa13ce2b30d061a519fc28b77b9bab8c8e45804ced5969d99821e1bc2159'
		},
		licence: {
			name: 'gcc-12-base_12.2.0-14+deb12u1_arm64.deb',
			sha1: 'b9cd0c11e6c44ac368d9ece58640f1129ad57231',
			sha256: '674cf6cba6d432bd200c45fe866c1652c7a53523cc2e7a613e05bc4abf7b5440'
		}
	}
} as const satisfies Record<string, LibraryPackages>;

/** The package's bytes, or an error when they are not the pinned ones. */
export function checkedPackage(bytes: Buffer, wanted: DebianPackage): Buffer {
	const actual = createHash('sha256').update(bytes).digest('hex');
	if (actual !== wanted.sha256) {
		throw new Error(`${wanted.name} has SHA-256 ${actual}, not the pinned ${wanted.sha256}`);
	}
	return bytes;
}

const AR_MAGIC = '!<arch>\n';
const AR_HEADER = 60;

/** One member of a .deb, which is an `ar` archive: 60-byte headers, contents padded to 2 bytes. */
export function debMember(deb: Buffer, wanted: string): Buffer {
	if (deb.toString('latin1', 0, AR_MAGIC.length) !== AR_MAGIC) {
		throw new Error('not a Debian package');
	}
	let at = AR_MAGIC.length;
	while (at + AR_HEADER <= deb.length) {
		const name = deb
			.toString('latin1', at, at + 16)
			.trim()
			.replace(/\/$/, '');
		const size = Number.parseInt(deb.toString('latin1', at + 48, at + 58).trim(), 10);
		const start = at + AR_HEADER;
		if (!Number.isSafeInteger(size) || size < 0 || start + size > deb.length) {
			throw new Error('the Debian package is damaged');
		}
		if (name === wanted) {
			return deb.subarray(start, start + size);
		}
		at = start + size + (size % 2);
	}
	throw new Error(`the Debian package has no ${wanted}`);
}

async function fetchPackage(wanted: DebianPackage): Promise<Buffer> {
	const url = `https://snapshot.debian.org/file/${wanted.sha1}`;
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`download failed: ${wanted.name}, ${url} (${String(response.status)})`);
	}
	return checkedPackage(Buffer.from(await response.arrayBuffer()), wanted);
}

/** Unpacks a package's files into `folder`. */
function unpack(deb: Buffer, folder: string): void {
	const data = join(folder, 'data.tar.xz');
	writeFileSync(data, debMember(deb, 'data.tar.xz'));
	const tar = spawnSync('tar', ['-xJf', data, '-C', folder], { stdio: 'inherit' });
	if (tar.status !== 0) {
		throw new Error(`tar could not unpack a Debian package (exit ${String(tar.status)})`);
	}
}

/** Puts libatomic.so.1 and its licence in `folder`. */
export async function addNodeLibraries(
	platform: keyof typeof LIBATOMIC,
	folder: string
): Promise<void> {
	const { triplet, library, licence } = LIBATOMIC[platform];
	const work = mkdtempSync(join(tmpdir(), 'bmuster-libatomic-'));
	try {
		for (const wanted of [library, licence]) {
			unpack(await fetchPackage(wanted), work);
		}
		mkdirSync(folder, { recursive: true });
		copyFileSync(
			join(work, 'usr', 'lib', triplet, 'libatomic.so.1'),
			join(folder, 'libatomic.so.1')
		);
		copyFileSync(
			join(work, 'usr', 'share', 'doc', 'gcc-12-base', 'copyright'),
			join(folder, 'LICENSE-libatomic')
		);
		writeFileSync(
			join(folder, 'README'),
			`libatomic.so.1 is part of GCC, from Debian's ${library.name}, unchanged.\n` +
				'Its licence is in LICENSE-libatomic; its source is at\n' +
				'https://snapshot.debian.org/package/gcc-12/12.2.0-14%2Bdeb12u1/\n'
		);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
