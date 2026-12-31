import { arrayBufferEquals } from '~/utils/array-buffer-equals'
import type { Vault } from 'obsidian'
import { basename, dirname, extname, join, normalize } from 'path-browserify'
import { v4 as uuid } from 'uuid'
import type { WebDAVClient } from 'webdav'
import { hasKnownFileSize } from '~/model/stat.model'
import type {
	StatModel,
	FileSyncRecordModel,
} from '~/migrations/versioned-types'
import i18n from '~/i18n'
import {
	emitLocalPathChanged,
	existsLocalPath,
	getLocalStateDir,
	isAdapterPath,
	writeLocalBinary,
} from '~/utils/local-vault-io'
import { mkdirsVault } from '~/utils/mkdirs-vault'
import { extractHttpStatus } from '~/utils/nutstore-dav-error'
import type { SyncLogger } from '~/sync/log'
import type {
	LocalStabilityContext,
	LocalStabilityExpectedSource,
} from '~/utils/local-stability'
import { sha256Hex } from '~/utils/sha256'
import { statMatchingLocalFile } from '~/utils/stat-vault-item'
import { statWebDAVItem } from '~/utils/stat-webdav-item'
import { getPathCollisionKey } from './path-collisions'
import { allowsConflictCopy } from './path-classifier'

const COPY_HASH_LENGTH = 8
const NUTSTORE_COPY_SUFFIX =
	/^(.+)-(NSConflict\d*|冲突\d*|conflict\d*)((?:-.*)?)$/i
const NUTSTORE_FINGERPRINT_SUFFIX = /^NSConflict-([0-9a-f]{8})$/i

export interface ParsedConflictCopyPath {
	originalPath: string
	label: string
	/** Present only when the suffix is exactly NSConflict-<hash8>. */
	hash?: string
}

function withPathName(path: string, name: string): string {
	const dir = dirname(path)
	return dir === '.' || dir === '' ? name : join(dir, name)
}

function splitFileName(path: string) {
	const name = basename(path)
	const extension = extname(name)
	return {
		stem: name.slice(0, name.length - extension.length),
		extension,
	}
}

export function buildConflictCopyPath(
	originalPath: string,
	contentHashHex: string,
): string {
	const { stem, extension } = splitFileName(originalPath)
	const hash = contentHashHex.slice(0, COPY_HASH_LENGTH).toLowerCase()
	return withPathName(originalPath, `${stem}-NSConflict-${hash}${extension}`)
}

/**
 * Structural parse only. Conflict copies without the exact plugin fingerprint
 * suffix carry variable Nutstore client metadata, so callers with filesystem
 * access must use resolveConflictCopyPath to require the original sibling.
 */
export function parseConflictCopyPath(
	path: string,
): ParsedConflictCopyPath | null {
	const { stem, extension } = splitFileName(path)
	const match = NUTSTORE_COPY_SUFFIX.exec(stem)
	if (!match) return null
	const [, originalStem, marker, trailing] = match
	if (!originalStem) return null
	const label = `${marker}${trailing ?? ''}`
	const fingerprint = NUTSTORE_FINGERPRINT_SUFFIX.exec(label)
	return {
		originalPath: withPathName(path, `${originalStem}${extension}`),
		label,
		...(fingerprint ? { hash: fingerprint[1].toLowerCase() } : {}),
	}
}

export function resolveConflictCopyPath(
	path: string,
	hasOriginal: (originalPath: string) => boolean,
): ParsedConflictCopyPath | null {
	const parsed = parseConflictCopyPath(path)
	if (!parsed) return null
	if (!hasOriginal(parsed.originalPath) && !parsed.hash) return null
	return parsed
}

export function matchesConflictCopyHash(
	pathHash: string,
	contentHash: string,
): boolean {
	return conflictCopyHash(contentHash) === pathHash
}

function conflictCopyHash(contentHash: string): string {
	return contentHash.slice(0, COPY_HASH_LENGTH).toLowerCase()
}

type FileStat = Extract<StatModel, { isDir: false }>

/** Only re-use a sibling after verifying its bytes. A user may have edited it. */
async function inspectRemoteCopy(
	webdav: WebDAVClient,
	path: string,
	bytes: ArrayBuffer,
) {
	let existing
	try {
		existing = await statWebDAVItem(webdav, path)
	} catch (error) {
		if (extractHttpStatus(error) !== 404) throw error
		return undefined
	}
	if (
		existing.isDir ||
		(hasKnownFileSize(existing) && existing.size !== bytes.byteLength)
	)
		return false
	const data = await webdav.getFileContents(path, {
		format: 'binary',
		details: false,
	})
	return arrayBufferEquals(data as ArrayBuffer, bytes) ? existing : false
}

export async function publishSafeConflictCopy(
	{
		vault,
		webdav,
		logger,
	}: { vault: Vault; webdav: WebDAVClient; logger: SyncLogger },
	{
		localStat,
		remoteStat,
		localBuffer,
		remoteBuffer,
	}: {
		localStat: FileStat
		remoteStat: FileStat
		localBuffer: ArrayBuffer
		remoteBuffer: ArrayBuffer
	},
	allowsCopyPath: ((path: string) => boolean) | undefined,
): Promise<{ original: FileSyncRecordModel; copy: FileSyncRecordModel }> {
	const context = (
		expectedSource: LocalStabilityExpectedSource = 'adapter',
	): LocalStabilityContext => ({
		logger,
		phase: 'conflict-copy',
		expectedSource,
	})
	const { path: localPath, mtime } = localStat
	const { path: remotePath, etag } = remoteStat
	if (!allowsConflictCopy(normalize(localPath), vault.configDir))
		throw new Error(
			i18n.t('sync.error.conflictCopyNotAllowed', { path: localPath }),
		)
	const copyHash = await sha256Hex(localBuffer)
	const directory = dirname(localPath)
	const { files, folders } = await vault.adapter.list(
		directory === '.' ? '' : directory,
	)
	const occupied = new Map(
		[...files, ...folders].map((path) => [getPathCollisionKey(path), path]),
	)
	const choosePath = async () => {
		const primary = buildConflictCopyPath(localPath, copyHash)
		const { stem, extension } = splitFileName(primary)
		for (let index = 0; index < 32; index++) {
			const copyPath = index
				? withPathName(primary, `${stem}-${index}${extension}`)
				: primary
			if (allowsCopyPath?.(copyPath) === false) continue
			const existing = occupied.get(getPathCollisionKey(copyPath))
			if (
				existing &&
				(existing !== copyPath ||
					!(await statMatchingLocalFile(
						vault,
						copyPath,
						localBuffer,
						undefined,
						context(),
					)))
			)
				continue
			const remoteCopyPath = join(dirname(remotePath), basename(copyPath))
			const current = await inspectRemoteCopy(
				webdav,
				remoteCopyPath,
				localBuffer,
			)
			if (current !== false)
				return { copyPath, remoteCopyPath, existingCopy: !!existing, current }
		}
		throw new Error(
			i18n.t('sync.error.conflictCopyPathUnavailable', { path: primary }),
		)
	}
	const { copyPath, remoteCopyPath, existingCopy, current } = await choosePath()
	if (
		localStat.size !== localBuffer.byteLength ||
		!(await statMatchingLocalFile(
			vault,
			localPath,
			localBuffer,
			mtime,
			context('vault'),
		))
	)
		throw new Error(
			i18n.t('sync.error.conflictLocalSnapshotChanged', { path: localPath }),
		)
	if (!existingCopy) {
		if (isAdapterPath(vault, copyPath)) {
			const stagingPath = join(
				getLocalStateDir(vault.configDir),
				'tmp',
				`${uuid()}.download`,
			)
			try {
				await mkdirsVault(vault, dirname(stagingPath))
				await writeLocalBinary(vault, stagingPath, localBuffer, {
					verify: 'bytes',
				})
				await vault.adapter.rename(stagingPath, copyPath)
			} finally {
				if (await existsLocalPath(vault, stagingPath)) {
					await vault.adapter.remove(stagingPath)
				}
			}
		} else await vault.createBinary(copyPath, localBuffer)
		emitLocalPathChanged(copyPath)
	}
	if (
		!(await statMatchingLocalFile(
			vault,
			copyPath,
			localBuffer,
			undefined,
			context(),
		))
	)
		throw new Error(
			i18n.t('sync.error.conflictCopyPathOccupied', { path: copyPath }),
		)
	if (
		!current &&
		!(await webdav.putFileContents(remoteCopyPath, localBuffer, {
			overwrite: true,
		}))
	)
		throw new Error('Upload failed')
	const currentCopy = current ?? (await statWebDAVItem(webdav, remoteCopyPath))
	if (currentCopy.isDir)
		throw new Error(
			i18n.t('sync.error.conflictCopyPathIsDirectory', { path: copyPath }),
		)
	const currentOriginal = await statWebDAVItem(webdav, remotePath)
	const localCopy = await statMatchingLocalFile(
		vault,
		copyPath,
		localBuffer,
		undefined,
		context(),
	)
	if (!localCopy)
		throw new Error(
			i18n.t('sync.error.conflictCopyChanged', { path: copyPath }),
		)
	if (
		currentOriginal.isDir ||
		currentOriginal.etag !== etag ||
		(hasKnownFileSize(currentOriginal) &&
			currentOriginal.size !== remoteBuffer.byteLength) ||
		!(await statMatchingLocalFile(
			vault,
			localPath,
			localBuffer,
			mtime,
			context('vault'),
		))
	)
		throw new Error(
			i18n.t('sync.error.conflictSnapshotChanged', { path: localPath }),
		)
	await writeLocalBinary(vault, localPath, remoteBuffer, { verify: 'bytes' })
	const local = await statMatchingLocalFile(
		vault,
		localPath,
		remoteBuffer,
		undefined,
		context(),
	)
	if (!local)
		throw new Error(
			i18n.t('sync.error.conflictResolutionUnverified', { path: localPath }),
		)
	const record = (
		local: FileStat,
		remote: FileStat,
		bytes: ArrayBuffer,
	): FileSyncRecordModel => {
		const { sizeUnknown: _, ...verified } = remote
		return {
			local,
			remote: {
				...verified,
				path: local.path,
				basename: local.basename,
				size: bytes.byteLength,
			},
		}
	}
	return {
		original: record(local, currentOriginal, remoteBuffer),
		copy: record(localCopy, currentCopy, localBuffer),
	}
}
