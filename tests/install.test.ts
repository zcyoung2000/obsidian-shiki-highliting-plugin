import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixtures: string[] = [];
const scripts = ['quick-install.sh', 'install-to-obsidian.sh', 'uninstall.sh'];

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'shiki installer-'));
	fixtures.push(root);
	const project = join(root, 'project');
	const config = join(root, 'vault', '.obsidian');
	const bin = join(root, 'bin');
	const local = join(config, 'plugins', 'shiki-highlighter-local');
	const upstream = join(config, 'plugins', 'shiki-highlighter');
	for (const directory of [project, bin, upstream]) mkdirSync(directory, { recursive: true });
	for (const script of scripts) copyFileSync(join(import.meta.dir, '..', script), join(project, script));
	writeFileSync(join(project, 'manifest.json'), JSON.stringify({ id: 'shiki-highlighter-local' }));
	writeFileSync(join(project, 'main.js'), 'previous build\n');
	writeFileSync(join(project, 'styles.css'), 'fixture styles\n');
	writeFileSync(join(upstream, 'data.json'), JSON.stringify({ darkTheme: 'github-dark' }));
	writeFileSync(join(upstream, 'main.js'), 'upstream build\n');
	writeFileSync(join(config, 'community-plugins.json'), JSON.stringify(['shiki-highlighter']));
	writeFileSync(
		join(bin, 'bun'),
		`#!/bin/bash
set -e
case "$1" in
    -p) exec "$SHIKI_TEST_BUN" "$@" ;;
    install) printf '%s\\n' "$*" >> "$SHIKI_TEST_LOG" ;;
    run)
        [ "$2" = build ] || exit 1
        printf '%s\\n' "$*" >> "$SHIKI_TEST_LOG"
        [ "$SHIKI_TEST_FAIL_BUILD" != 1 ] || exit 1
        printf 'fixture built main\\n' > main.js
        ;;
    *) exit 1 ;;
esac
`,
	);
	chmodSync(join(bin, 'bun'), 0o755);
	const read = (path: string) => readFileSync(path, 'utf8');
	return {
		project,
		config,
		local,
		upstream,
		read,
		backups: () => readdirSync(config).filter(name => name.startsWith('plugin-backup-')),
		run: (script: string, input = '', args = [config], env: Record<string, string> = {}) =>
			spawnSync('bash', [join(project, script), ...args], {
				cwd: root,
				input,
				encoding: 'utf8',
				timeout: 30_000,
				env: {
					...process.env,
					PATH: `${bin}:${process.env.PATH}`,
					OBSIDIAN_CONFIG_DIR: config,
					SHIKI_TEST_BUN: process.execPath,
					SHIKI_TEST_LOG: join(project, 'calls.log'),
					...env,
				},
			}),
	};
}

afterEach(() => {
	for (const path of fixtures.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe('local plugin installation', () => {
	for (const script of scripts.slice(0, 2)) {
		test(`${script} installs the local build and migrates settings without changing upstream`, () => {
			const install = fixture();
			const result = install.run(script, 'y\n');
			expect(result.status).toBe(0);
			expect(install.read(join(install.local, 'main.js'))).toBe('fixture built main\n');
			for (const file of ['manifest.json', 'styles.css']) {
				expect(install.read(join(install.local, file))).toBe(install.read(join(install.project, file)));
			}
			expect(install.read(join(install.local, 'data.json'))).toBe(install.read(join(install.upstream, 'data.json')));
			expect(install.read(join(install.upstream, 'main.js'))).toBe('upstream build\n');
			expect(JSON.parse(install.read(join(install.config, 'community-plugins.json')))).toEqual(['shiki-highlighter']);
			const calls = install.read(join(install.project, 'calls.log'));
			expect(calls).toBe(script === 'quick-install.sh' ? 'run build\n' : 'install --frozen-lockfile\nrun build\n');
		});

		test(`${script} preserves local settings and custom files and backs up the previous build outside plugins`, () => {
			const install = fixture();
			mkdirSync(install.local);
			writeFileSync(join(install.local, 'data.json'), '{"lightTheme":"light-plus"}');
			writeFileSync(join(install.local, 'custom.json'), '{"custom":true}');
			writeFileSync(join(install.local, 'main.js'), 'old local build\n');
			expect(install.run(script, 'y\n').status).toBe(0);
			expect(install.read(join(install.local, 'data.json'))).toBe('{"lightTheme":"light-plus"}');
			expect(install.read(join(install.local, 'custom.json'))).toBe('{"custom":true}');
			const backups = install.backups();
			expect(backups).toHaveLength(1);
			const backup = join(install.config, backups[0], 'shiki-highlighter-local');
			expect(install.read(join(backup, 'main.js'))).toBe('old local build\n');
			expect(install.read(join(backup, 'data.json'))).toBe('{"lightTheme":"light-plus"}');
		});

		test(`${script} refuses the upstream plugin ID`, () => {
			const install = fixture();
			writeFileSync(join(install.project, 'manifest.json'), JSON.stringify({ id: 'shiki-highlighter' }));
			expect(install.run(script, 'y\n').status).not.toBe(0);
			expect(existsSync(install.local)).toBe(false);
			expect(existsSync(join(install.project, 'calls.log'))).toBe(false);
			expect(install.read(join(install.upstream, 'main.js'))).toBe('upstream build\n');
		});

		test(`${script} leaves an existing installation untouched when the build fails`, () => {
			const install = fixture();
			mkdirSync(install.local);
			writeFileSync(join(install.local, 'main.js'), 'old local build\n');
			expect(install.run(script, 'y\n', undefined, { SHIKI_TEST_FAIL_BUILD: '1' }).status).not.toBe(0);
			expect(install.read(join(install.local, 'main.js'))).toBe('old local build\n');
			expect(install.backups()).toHaveLength(0);
		});
	}

	test('the interactive installer exits without building or installing when declined', () => {
		const install = fixture();
		expect(install.run('install-to-obsidian.sh', 'n\n').status).toBe(0);
		expect(existsSync(install.local)).toBe(false);
		expect(existsSync(join(install.project, 'calls.log'))).toBe(false);
	});

	test('the destination argument takes priority over the environment', () => {
		const install = fixture();
		expect(install.run('quick-install.sh', '', undefined, { OBSIDIAN_CONFIG_DIR: '/nonexistent-shiki-config' }).status).toBe(0);
		expect(existsSync(join(install.local, 'main.js'))).toBe(true);
	});

	test('the environment destination is used when no argument is passed', () => {
		const install = fixture();
		expect(install.run('quick-install.sh', '', []).status).toBe(0);
		expect(existsSync(join(install.local, 'main.js'))).toBe(true);
	});

	test('the uninstaller archives only the local installation', () => {
		const install = fixture();
		mkdirSync(install.local);
		writeFileSync(join(install.local, 'data.json'), '{"keep":true}');
		expect(install.run('uninstall.sh').status).toBe(0);
		expect(existsSync(install.local)).toBe(false);
		expect(install.read(join(install.upstream, 'main.js'))).toBe('upstream build\n');
		const backups = install.backups();
		expect(backups).toHaveLength(1);
		expect(install.read(join(install.config, backups[0], 'shiki-highlighter-local', 'data.json'))).toBe('{"keep":true}');
	});
});
