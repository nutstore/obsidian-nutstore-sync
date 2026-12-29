import { Subject } from 'rxjs'

export type MigrationArea = 'settings' | 'sessions' | 'sync'
export type MigrationProgress =
	| {
			id: symbol
			phase: 'running'
			area: MigrationArea
			completed: number
			total: number
	  }
	| { id: symbol; phase: 'finished' }

const progress = new Subject<MigrationProgress>()
export const onMigrationProgress = () => progress.asObservable()

/** One lifetime for each migration or longer item-based import. */
export function trackMigration<T>(
	area: MigrationArea,
	total: number,
	work: (advance: (completed: number) => void) => T,
): T {
	if (total <= 0) return work(() => {})
	const id = Symbol()
	const advance = (completed: number) =>
		progress.next({ id, phase: 'running', area, completed, total })
	const finish = () => progress.next({ id, phase: 'finished' })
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
