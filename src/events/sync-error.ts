import { Subject } from 'rxjs'

interface SyncErrorEvent {
	error: Error
	phase: 'beforeRun' | 'run'
}

const syncError = new Subject<SyncErrorEvent>()

export const onSyncError = () => syncError.asObservable()
export const emitSyncError = (
	error: Error,
	phase: SyncErrorEvent['phase'] = 'run',
) => syncError.next({ error, phase })
