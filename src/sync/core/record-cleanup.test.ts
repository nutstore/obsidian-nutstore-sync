import { describe, expect, it } from 'vitest'
import type { FsWalkResult } from '~/fs/fs.interface'
import { collectWalkPaths, shouldCreateCleanRecordTask } from './record-cleanup'

const recordPath = 'Notes 笔记🌿/Entry 记录.md'
function entry(path: string, ignored: boolean): FsWalkResult {
	return {
		stat: {
			path,
			basename: path.split('/').pop() ?? path,
			isDir: false,
			isDeleted: false,
			mtime: 1,
			size: 1,
		},
		ignored,
	}
}
function isOrphan(local: FsWalkResult[], remote: FsWalkResult[]) {
	return shouldCreateCleanRecordTask(
		recordPath,
		collectWalkPaths(local),
		collectWalkPaths(remote),
	)
}

type Presence = 'absent' | 'visible' | 'ignored'
const states: Presence[] = ['absent', 'visible', 'ignored']
function walk(state: Presence): FsWalkResult[] {
	return state === 'absent' ? [] : [entry(recordPath, state === 'ignored')]
}

describe('orphaned synchronization records', () => {
	for (const local of states) {
		for (const remote of states) {
			it(`cleans only after absence on both sides (local ${local}, remote ${remote})`, () => {
				expect(isOrphan(walk(local), walk(remote))).toBe(
					local === 'absent' && remote === 'absent',
				)
			})
		}
	}

	it('distinguishes an exact path from a parent, sibling or longer name', () => {
		const local = [
			entry('Notes 笔记🌿', true),
			entry(`${recordPath}.archive`, false),
		]
		const remote = [entry('Notes 笔记🌿/Other 其他.md', false)]
		expect(isOrphan(local, remote)).toBe(true)
	})

	it('retains history as inclusion changes until the path disappears from both sides', () => {
		const local = [entry(recordPath, false)]
		const remote = [entry(recordPath, true)]
		expect(isOrphan(local, remote)).toBe(false)
		local[0].ignored = true
		expect(isOrphan(local, remote)).toBe(false)
		remote[0].ignored = false
		expect(isOrphan([], remote)).toBe(false)
		expect(isOrphan([], [])).toBe(true)
	})
})
