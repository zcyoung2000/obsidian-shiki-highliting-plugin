import builtins from 'builtin-modules';
import esbuild from 'esbuild';
import { getBuildBanner } from 'build/buildBanner';
import { nodeModulesPolyfillPlugin } from 'esbuild-plugins-node-modules-polyfill';

const banner = getBuildBanner('Release Build', version => version);

// 并行构建主文件和 Worker
const [mainBuild, workerBuild] = await Promise.all([
	// 主插件构建
	esbuild.build({
		banner: {
			js: banner,
		},
		entryPoints: ['src/main.ts'],
		bundle: true,
		external: [
			'obsidian',
			'electron',
			'@codemirror/autocomplete',
			'@codemirror/collab',
			'@codemirror/commands',
			'@codemirror/language',
			'@codemirror/lint',
			'@codemirror/search',
			'@codemirror/state',
			'@codemirror/view',
			'@lezer/common',
			'@lezer/highlight',
			'@lezer/lr',
			...builtins,
		],
		format: 'cjs',
		target: 'es2018',
		logLevel: 'info',
		sourcemap: false,
		treeShaking: true,
		outfile: 'main.js',
		minify: true,
		metafile: true,
		define: {
			MB_GLOBAL_CONFIG_DEV_BUILD: 'false',
		},
		plugins: [
			nodeModulesPolyfillPlugin({
				modules: {
					fs: true,
					path: true,
					url: true,
				},
			}),
		],
	}),
	// Worker 构建
	esbuild.build({
		entryPoints: ['src/workers/shiki.worker.ts'],
		bundle: true,
		format: 'iife',
		target: 'es2018',
		logLevel: 'info',
		sourcemap: false,
		treeShaking: true,
		outfile: 'workers/shiki.worker.js',
		minify: true,
		metafile: true,
		// Worker 不需要 polyfill Node 模块
		plugins: [],
	}),
]);

const file = Bun.file('meta.txt');
await Bun.write(file, JSON.stringify(mainBuild.metafile, null, '\t'));

const workerMetaFile = Bun.file('workers/meta.txt');
await Bun.write(workerMetaFile, JSON.stringify(workerBuild.metafile, null, '\t'));

process.exit(0);
