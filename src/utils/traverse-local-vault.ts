import { normalizePath, type Vault } from 'obsidian'
import type { StatModel } from '~/migrations/versioned-types'
import { SyncScope, type ScanIssue, type ScanSnapshot } from '~/sync/scope'
import { isAbortError } from './abort'
import { runAsyncPool, type AsyncPoolOptions } from './async-pool'
import { LocalScanError } from './local-scan-error'
import { getConfigDirSystemTraversalRules } from './config-dir-rules'
import GlobMatch from './glob-match'
import { statVaultItem } from './stat-vault-item'

export type TraverseLocalVaultOptions = AsyncPoolOptions

type ScanTask =
	| { kind: 'list'; path: string; root: boolean }
	| { kind: 'stat'; path: string; isDir: boolean }

type ScanResult =
	| { kind: 'listed'; items: Awaited<ReturnType<Vault['adapter']['list']>> }
	| { kind: 'excluded'; path: string }
	| { kind: 'stat'; stat: StatModel }
	| { kind: 'issue'; issue: ScanIssue }

export async function traverseLocalVault(
	vault: Vault,
	from: string,
	scope = new SyncScope([], vault.configDir),
	options?: TraverseLocalVaultOptions,
): Promise<ScanSnapshot> {
	const entries: ScanSnapshot['entries'] = []
	const issues: ScanSnapshot['issues'] = []
	const ignores = getConfigDirSystemTraversalRules(vault.configDir).map(
		(rule) => new GlobMatch(rule.expr, rule.options),
	)

	await runAsyncPool<ScanTask, ScanResult>(
		[{ kind: 'list', path: from, root: true }],
		async (task) => {
			const path = normalizePath(task.path)
			if (task.kind === 'list') {
				try {
					return { kind: 'listed', items: await vault.adapter.list(path) }
				} catch (cause) {
					if (isAbortError(cause)) throw cause
					if (task.root) throw new LocalScanError(path, { cause })
					return { kind: 'issue', issue: { path, operation: 'list', cause } }
				}
			}
			if (
				!scope.includes(path, task.isDir) ||
				ignores.some((rule) => rule.test(path))
			) {
				return { kind: 'excluded', path }
			}
			try {
				const stat = await statVaultItem(vault, path)
				if (!stat) throw new Error(`Listed entry has no metadata: '${path}'`)
				return { kind: 'stat', stat }
			} catch (cause) {
				if (isAbortError(cause)) throw cause
				return { kind: 'issue', issue: { path, operation: 'stat', cause } }
			}
		},
		(result, enqueue) => {
			switch (result.kind) {
				case 'listed':
					for (const path of result.items.files)
						enqueue({ kind: 'stat', path, isDir: false })
					for (const path of result.items.folders)
						enqueue({ kind: 'stat', path, isDir: true })
					break
				case 'excluded':
					scope.protect(result.path)
					break
				case 'stat':
					entries.push(result.stat)
					if (result.stat.isDir) {
						enqueue({ kind: 'list', path: result.stat.path, root: false })
					}
					break
				case 'issue':
					issues.push(result.issue)
					scope.report(result.issue)
					break
			}
		},
		options,
	)
	return {
		entries: entries.filter((stat) => scope.includes(stat.path, stat.isDir)),
		issues,
	}
}
