import { BehaviorSubject, type Observable } from 'rxjs'

export type MigrationArea = 'settings' | 'sessions' | 'sync'

export interface MigrationTask {
	readonly id: symbol
	readonly area: MigrationArea
	readonly completed: number
	readonly total: number
}

export type MigrationState =
	{ phase: 'idle' } | { phase: 'running'; tasks: readonly MigrationTask[] }

const active = new Map<symbol, MigrationTask>()
let runActive = false
const state = new BehaviorSubject<MigrationState>({ phase: 'idle' })

function publish() {
	if (!runActive && active.size === 0) {
		state.next({ phase: 'idle' })
		return
	}
	state.next({ phase: 'running', tasks: [...active.values()] })
}

export const observeMigrationState = (): Observable<MigrationState> =>
	state.asObservable()

export function startMigrationRun() {
	runActive = true
	publish()
}

export function finishMigrationRun() {
	runActive = false
	active.clear()
	publish()
}

/** One lifetime for each migration or longer item-based import. */
export function trackMigration<T>(
	area: MigrationArea,
	total: number,
	work: (advance: (completed: number) => void) => T,
): T {
	if (total <= 0) return work(() => {})
	const id = Symbol()
	const advance = (completed: number) => {
		active.set(id, { id, area, completed, total })
		publish()
	}
	const finish = () => {
		active.delete(id)
		publish()
	}
	advance(0)
	try {
		const result = work(advance)
		if (result instanceof Promise) return result.finally(finish) as T
		finish()
		return result
	} catch (error) {
		finish()
		throw error
	}
}
