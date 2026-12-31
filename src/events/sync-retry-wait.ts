import { Subject } from 'rxjs'

export interface SyncRetryWaitEvent {
	/** Absolute deadline of the next retry, or null when no countdown is active. */
	retryAt: number | null
}

const syncRetryWait = new Subject<SyncRetryWaitEvent>()

export const onSyncRetryWait = () => syncRetryWait.asObservable()

export const emitSyncRetryWait = (retryAt: number | null) =>
	syncRetryWait.next({ retryAt })
