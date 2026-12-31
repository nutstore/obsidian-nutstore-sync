import { extractHttpStatus } from './nutstore-dav-error'

const PREVIOUS_503_MESSAGE = 'Invalid response: 503 Service Unavailable'

/**
 * Identifies HTTP 503 responses across `webdav` client errors,
 * `requestUrl` failures, and wrapped `TaskError`s.
 */
export function is503Error(error: unknown): boolean {
	if (error === PREVIOUS_503_MESSAGE) {
		return true
	}
	if (error instanceof Error && error.message === PREVIOUS_503_MESSAGE) {
		return true
	}
	return extractHttpStatus(error) === 503
}
