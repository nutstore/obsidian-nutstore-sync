import i18n from '~/i18n'
import { is503Error } from './is-503-error'
import {
	extractHttpStatus,
	extractNutstoreDavException,
} from './nutstore-dav-error'

/** A task error keeps its original reason unless a known retry applies. */
export function describeSyncError(error: Error): string {
	const exception = extractNutstoreDavException(error)
	if (
		exception === 'TrafficRateExhausted' ||
		exception === 'StorageSpaceExhausted' ||
		exception === 'AccountExpired'
	) {
		return i18n.t(`sync.remoteErrors.${exception}`)
	}
	return is503Error(error)
		? i18n.t('sync.error.requestsTooFrequent')
		: error.message
}

/** A run-level rejection is not enough to infer quota, plan, or account status. */
export function describeSyncRunError(error: Error): string {
	const exception = extractNutstoreDavException(error)
	if (
		exception === 'TrafficRateExhausted' ||
		exception === 'StorageSpaceExhausted' ||
		exception === 'AccountExpired'
	)
		return describeSyncError(error)
	return extractHttpStatus(error) === 403
		? i18n.t('sync.remoteRejected')
		: describeSyncError(error)
}
