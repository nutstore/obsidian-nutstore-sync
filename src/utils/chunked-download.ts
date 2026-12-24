import { normalizePath, Platform, Vault } from 'obsidian'
import { dirname } from 'path-browserify'
import type { BufferLike, WebDAVClient } from 'webdav'
import { parseMobileAppDownloadFileChunkSize } from './download-chunk-size'
import { writeLocalBinary } from './local-vault-io'
import logger from './logger'
import { mkdirsVault } from './mkdirs-vault'
import { toArrayBuffer } from './uint8array-to-arraybuffer'

export interface DownloadRemoteFileOptions {
	vault: Vault
	webdav: WebDAVClient
	remotePath: string
	localPath: string
	remoteSize?: number
	mobileAppDownloadFileChunkSize?: string
	/** Called immediately before replacing the local file. */
	beforeWrite?: () => Promise<boolean>
}

export async function downloadRemoteFile(options: DownloadRemoteFileOptions) {
	if (
		!Platform.isMobileApp ||
		options.remoteSize === undefined ||
		options.remoteSize <= 0
	) {
		return downloadRemoteFileWhole(options)
	}
	return downloadRemoteFileInChunks({
		...options,
		remoteSize: options.remoteSize,
	})
}

export function bufferLikeToArrayBuffer(buffer: BufferLike): ArrayBuffer {
	if (buffer instanceof ArrayBuffer) {
		return buffer
	}
	return toArrayBuffer(buffer)
}

export async function readRemoteBinary(
	webdav: WebDAVClient,
	remotePath: string,
	remoteSize?: number,
) {
	const file = (await webdav.getFileContents(remotePath, {
		format: 'binary',
		details: false,
	})) as BufferLike
	const arrayBuffer = bufferLikeToArrayBuffer(file)
	if (remoteSize !== undefined && arrayBuffer.byteLength !== remoteSize) {
		throw new Error('Remote Size Not Match!')
	}
	return arrayBuffer
}

async function downloadRemoteFileWhole({
	vault,
	webdav,
	remotePath,
	localPath,
	remoteSize,
	beforeWrite,
}: DownloadRemoteFileOptions) {
	const arrayBuffer = await readRemoteBinary(webdav, remotePath, remoteSize)
	if (beforeWrite && !(await beforeWrite()))
		throw new Error('Local file changed while downloading')
	await mkdirsVault(vault, dirname(normalizePath(localPath)))
	await writeLocalBinary(vault, localPath, arrayBuffer)
	return arrayBuffer
}

async function downloadRemoteFileInChunks({
	vault,
	webdav,
	remotePath,
	localPath,
	remoteSize,
	mobileAppDownloadFileChunkSize,
	beforeWrite,
}: DownloadRemoteFileOptions & { remoteSize: number }) {
	const normalizedLocalPath = normalizePath(localPath)
	await mkdirsVault(vault, dirname(normalizedLocalPath))

	const chunkSize = parseMobileAppDownloadFileChunkSize(
		mobileAppDownloadFileChunkSize,
	)
	// Fill one buffer so peak assembly memory is the file plus the current chunk.
	// Commit only after every range is validated; no temporary filesystem paths.
	const content = new ArrayBuffer(remoteSize)
	const contentView = new Uint8Array(content)
	let offset = 0
	let chunkIndex = 0

	logger.info(
		`[ChunkedDownload] start ${remotePath} (${remoteSize} bytes, chunkSize=${chunkSize})`,
	)

	while (offset < remoteSize) {
		const end = Math.min(offset + chunkSize, remoteSize) - 1
		const response = await webdav.customRequest(remotePath, {
			method: 'GET',
			headers: {
				Range: `bytes=${offset}-${end}`,
			},
		})
		if (response.status !== 206) {
			throw new Error(`Range download failed with status ${response.status}`)
		}
		const chunk = await response.arrayBuffer()
		const expectedLength = end - offset + 1
		if (chunk.byteLength !== expectedLength) {
			throw new Error('Remote chunk size not match!')
		}
		contentView.set(new Uint8Array(chunk), offset)
		offset += chunk.byteLength
		chunkIndex++
		if (chunkIndex % 5 === 0) {
			logger.debug(
				`[ChunkedDownload] progress ${offset}/${remoteSize} bytes (chunk #${chunkIndex})`,
			)
		}
	}

	if (offset !== remoteSize) {
		throw new Error('Remote Size Not Match!')
	}
	if (beforeWrite && !(await beforeWrite()))
		throw new Error('Local file changed while downloading')
	await writeLocalBinary(vault, normalizedLocalPath, content)
	logger.info(`[ChunkedDownload] done ${remotePath} (${chunkIndex} chunks)`)
	return content
}
