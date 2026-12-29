import { fromUint8Array } from 'js-base64'
import {
	type BufferEncoding,
	type CpOptions,
	type FileContent,
	type FsStat,
	type IFileSystem,
	type MkdirOptions,
	type RmOptions,
} from 'just-bash/browser'
import { normalizePath, TFile, TFolder, type App } from 'obsidian'
import { posix as pathPosix } from 'path-browserify'
import { decodeReversibleFileSnapshot } from '~/ai/chat/messages/reversible-content'
import type {
	ReversibleFileSnapshot,
	ReversibleToolOp,
} from '~/migrations/versioned-types'
import { listAvailableAdapterEntries } from '~/ai/tools/available-adapter-entries'
import type {
	AIDualPathFileOperation,
	AISinglePathFileOperation,
} from '~/ai/tools/file-operation'
import type { PermissionGuard } from '~/ai/tools/permission-guard'
import {
	emitLocalPathChanged,
	existsLocalPath,
	isAdapterPath,
	readLocalBinary,
	removeLocalPath,
	writeLocalBinary,
} from '~/utils/local-vault-io'
import { mkdirsVault } from '~/utils/mkdirs-vault'
import { statVaultItem } from '~/utils/stat-vault-item'
import { toArrayBuffer } from '~/utils/uint8array-to-arraybuffer'
import { AGENTS_VAULT_PATH } from './mount-points'
import { normalizeVirtualPath } from './virtual-path'

const FILE_MODE = 0o644
const DIR_MODE = 0o755
type ReadFileOptions = { encoding?: BufferEncoding | null }
type WriteFileOptions = { encoding?: BufferEncoding }

/**
 * Domain-neutral write policy for one vault filesystem view. Callbacks receive
 * vault-relative paths, exactly like the read observer.
 */
export interface ObsidianVaultFsOptions {
	/** Vault-relative storage root for a mounted filesystem. */
	rootPath?: string
	/**
	 * Host-owned paths. Every mutating operation throws for these paths instead
	 * of changing them.
	 */
	readOnlyPath?: (vaultPath: string) => boolean
	/**
	 * Paths whose mutations never prompt for confirmation. Dual-path
	 * operations only skip the prompt when both ends match; a half-approved
	 * move or copy still needs a user decision.
	 */
	autoApprovePermission?: (vaultPath: string) => boolean
	/**
	 * Read-only directories that may still be created (for example a new App
	 * directory). Their creation is allowed; removal and renaming stay blocked.
	 */
	creatablePath?: (vaultPath: string) => boolean
	/** Observes every successful mutation by vault-relative path. */
	onWrite?: (vaultPath: string) => void
}

function getEncoding(
	options?: ReadFileOptions | WriteFileOptions | BufferEncoding | null,
) {
	if (!options) {
		return 'utf8'
	}
	return typeof options === 'string' ? options : (options.encoding ?? 'utf8')
}

export function decodeContent(
	content: Uint8Array,
	options?: ReadFileOptions | BufferEncoding,
) {
	const encoding = getEncoding(options)
	if (encoding === 'base64') {
		return fromUint8Array(content, false)
	}
	if (encoding === 'hex') {
		return Array.from(content)
			.map((byte) => byte.toString(16).padStart(2, '0'))
			.join('')
	}
	if (encoding === 'binary' || encoding === 'latin1') {
		const chunkSize = 0x8000
		let result = ''
		for (let i = 0; i < content.length; i += chunkSize) {
			result += String.fromCharCode(
				...content.subarray(i, Math.min(i + chunkSize, content.length)),
			)
		}
		return result
	}
	return new TextDecoder('utf-8').decode(content)
}

export function encodeContent(
	content: FileContent,
	options?: WriteFileOptions | BufferEncoding,
) {
	if (content instanceof Uint8Array) {
		return content
	}

	const encoding = getEncoding(options)
	if (encoding === 'base64') {
		if (typeof Buffer !== 'undefined') {
			return Uint8Array.from(Buffer.from(content, 'base64'))
		}
		const decoded = atob(content)
		return Uint8Array.from(decoded, (char) => char.charCodeAt(0))
	}
	if (encoding === 'hex') {
		const bytes = new Uint8Array(content.length / 2)
		for (let i = 0; i < content.length; i += 2) {
			bytes[i / 2] = Number.parseInt(content.slice(i, i + 2), 16)
		}
		return bytes
	}
	if (encoding === 'binary' || encoding === 'latin1') {
		const bytes = new Uint8Array(content.length)
		for (let i = 0; i < content.length; i++) {
			bytes[i] = content.charCodeAt(i) & 0xff
		}
		return bytes
	}

	return new TextEncoder().encode(content)
}

function getPathDepth(path: string) {
	return path.split('/').filter(Boolean).length
}

function joinVirtualPath(parent: string, name: string) {
	return parent === '/' ? `/${name}` : `${parent}/${name}`
}

export interface VaultPathIndex {
	getAllPaths(): string[]
	recordPath(path: string): void
	forgetPath(path: string): void
}

/**
 * Shared empty index for direct-path callers (`apply_patch`, `bash`, etc.) that
 * never read `getAllPaths()`. Avoids scanning the entire vault and `.agents/`
 * tree or tracking path mutations in a Set that is never queried.
 */
export const NOOP_VAULT_PATH_INDEX: VaultPathIndex = {
	getAllPaths() {
		return ['/']
	},
	recordPath() {},
	forgetPath() {},
}

class MutableVaultPathIndex implements VaultPathIndex {
	private readonly paths = new Set<string>(['/'])

	constructor(initialPaths: string[] = []) {
		for (const path of initialPaths) this.recordPath(path)
	}

	recordPath(inputPath: string) {
		const normalized = normalizeVirtualPath(inputPath)
		this.paths.add('/')
		let current = ''
		for (const part of normalized.split('/').filter(Boolean)) {
			current = `${current}/${part}`
			this.paths.add(current)
		}
	}

	forgetPath(inputPath: string) {
		const normalized = normalizeVirtualPath(inputPath)
		const prefix = `${normalized}/`
		for (const path of this.paths) {
			if (path === normalized || path.startsWith(prefix)) {
				this.paths.delete(path)
			}
		}
		this.paths.add('/')
	}

	getAllPaths() {
		return [...this.paths].sort()
	}
}

export function isNotFoundError(error: unknown): error is Error {
	if (!(error instanceof Error)) return false
	const code = (error as { code?: unknown }).code
	return code === 'ENOENT' || error.message.includes('ENOENT')
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
	if (left.length !== right.length) return false
	for (let index = 0; index < left.length; index += 1) {
		if (left[index] !== right[index]) return false
	}
	return true
}

export class ReversibleOpRecorder {
	private captureDepth = 0
	private readonly virtualInitial = new Map<
		string,
		ReversibleFileSnapshot | { kind: 'dir' } | undefined
	>()
	private readonly virtualLatest = new Map<
		string,
		ReversibleFileSnapshot | { kind: 'dir' } | undefined
	>()
	/**
	 * Scoped to one tool invocation: compares freshly deflated snapshots without
	 * reading Blobs back or running `inflateSync` in `getNetOperations()`.
	 */
	private readonly compressedBytesBySnapshot = new WeakMap<
		ReversibleFileSnapshot,
		Uint8Array
	>()

	get isCapturing() {
		return this.captureDepth > 0
	}
	beginCapture() {
		this.captureDepth++
	}
	endCapture() {
		this.captureDepth--
	}

	hasInitial(path: string) {
		return this.virtualInitial.has(path)
	}

	getInitial(path: string) {
		return this.virtualInitial.get(path)
	}

	registerCompressedBytes(
		snapshot: ReversibleFileSnapshot,
		compressedBytes: Uint8Array,
	) {
		this.compressedBytesBySnapshot.set(snapshot, compressedBytes)
	}

	recordVirtualTransition(
		path: string,
		before: ReversibleFileSnapshot | { kind: 'dir' } | undefined,
		after: ReversibleFileSnapshot | { kind: 'dir' } | undefined,
	) {
		if (!this.virtualInitial.has(path)) this.virtualInitial.set(path, before)
		this.virtualLatest.set(path, after)
	}

	private async sameFileContent(
		left: Extract<ReversibleToolOp, { operation: 'update' }>['before'],
		right: Extract<ReversibleToolOp, { operation: 'update' }>['before'],
	) {
		const leftCompressed = this.compressedBytesBySnapshot.get(left)
		const rightCompressed = this.compressedBytesBySnapshot.get(right)
		if (leftCompressed && rightCompressed) {
			return bytesEqual(leftCompressed, rightCompressed)
		}
		const [leftBuffer, rightBuffer] = await Promise.all([
			decodeReversibleFileSnapshot(left),
			decodeReversibleFileSnapshot(right),
		])
		return bytesEqual(new Uint8Array(leftBuffer), new Uint8Array(rightBuffer))
	}

	async getNetOperations(): Promise<ReversibleToolOp[]> {
		const result: ReversibleToolOp[] = []
		for (const [path, initial] of [...this.virtualInitial].sort(
			([left], [right]) => {
				const depth = getPathDepth(left) - getPathDepth(right)
				return depth !== 0 ? depth : left.localeCompare(right)
			},
		)) {
			const after = this.virtualLatest.get(path)
			if (!initial && after) {
				result.push({
					vaultPath: path,
					operation: 'create',
					before: { kind: after.kind },
					after,
				})
			} else if (initial && !after) {
				result.push({ vaultPath: path, operation: 'delete', before: initial })
			} else if (initial?.kind === 'file' && after?.kind === 'file') {
				if (!(await this.sameFileContent(initial, after))) {
					result.push({
						vaultPath: path,
						operation: 'update',
						before: initial,
						after,
					})
				}
			} else if (initial && after && initial.kind !== after.kind) {
				result.push({ vaultPath: path, operation: 'delete', before: initial })
				result.push({
					vaultPath: path,
					operation: 'create',
					before: { kind: after.kind },
					after,
				})
			}
		}
		return result
	}
}

export class ObsidianVaultFs implements IFileSystem {
	private readonly pathIndex: VaultPathIndex

	constructor(
		private readonly app: Pick<App, 'vault' | 'fileManager'>,
		initialPaths: string[] | VaultPathIndex = [],
		private readonly permissionGuard?: PermissionGuard,
		private readonly onRead?: (vaultPath: string) => void,
		private readonly options: ObsidianVaultFsOptions = {},
	) {
		this.pathIndex = Array.isArray(initialPaths)
			? new MutableVaultPathIndex(initialPaths)
			: initialPaths
	}

	private get vault() {
		return this.app.vault
	}

	private async checkPermission(
		request:
			| { kind: AISinglePathFileOperation; path: string }
			| { kind: AIDualPathFileOperation; src: string; dest: string },
	): Promise<void> {
		if (!this.permissionGuard) return
		if (
			'src' in request
				? this.isAutoApprovedPermission(request.src) &&
					this.isAutoApprovedPermission(request.dest)
				: this.isAutoApprovedPermission(request.path)
		)
			return
		const normalizedRequest =
			'src' in request
				? {
						type: 'fs' as const,
						fs: {
							kind: request.kind,
							src: this.toPermissionPath(request.src),
							dest: this.toPermissionPath(request.dest),
						},
					}
				: {
						type: 'fs' as const,
						fs: {
							kind: request.kind,
							path: this.toPermissionPath(request.path),
						},
					}
		await this.permissionGuard({
			...normalizedRequest,
		})
	}

	private toPermissionPath(path: string) {
		const normalized = normalizeVirtualPath(path)
		return `/${this.toVaultPath(normalized)}`
	}

	private toVaultPath(inputPath: string) {
		const normalized = normalizeVirtualPath(inputPath)
		const relative = [this.options.rootPath, normalized.slice(1)]
			.filter(Boolean)
			.join('/')
		return relative ? normalizePath(relative) : ''
	}

	private isAutoApprovedPermission(inputPath: string) {
		return (
			this.options.autoApprovePermission?.(this.toVaultPath(inputPath)) === true
		)
	}

	/** Refuse to mutate host-owned paths before any prompt or side effect. */
	private assertWritable(...paths: string[]) {
		for (const path of paths) {
			const vaultPath = this.toVaultPath(path)
			if (this.options.readOnlyPath?.(vaultPath)) {
				throw new Error(
					`EROFS: ${vaultPath} is managed by the App host and is read-only`,
				)
			}
		}
	}

	/** Host-owned directories are creatable but never removable or renameable. */
	private isCreatable(inputPath: string) {
		return this.options.creatablePath?.(this.toVaultPath(inputPath)) === true
	}

	/** Notify the write observer after a mutation has reached the vault. */
	private notifyWrite(path: string) {
		this.options.onWrite?.(this.toVaultPath(path))
	}

	private isInternalDirectory(inputPath: string) {
		// Mounted views resolve paths inside their own root. Vault-wide
		// virtual directories and configuration do not belong to that view.
		if (this.options.rootPath) return false
		const normalized = normalizeVirtualPath(inputPath)
		const configDir = `/${normalizePath(this.vault.configDir)}`
		return normalized === `/${AGENTS_VAULT_PATH}` || normalized === configDir
	}

	private async listDirectory(inputPath: string) {
		const normalized = normalizeVirtualPath(inputPath)
		const adapterPath = this.toVaultPath(normalized)
		if (typeof this.vault.adapter.list === 'function') {
			if (
				this.isInternalDirectory(normalized) &&
				!(await this.vault.adapter.exists(adapterPath))
			) {
				return { files: [], folders: [] }
			}
			const listed = await listAvailableAdapterEntries(
				this.vault.adapter,
				adapterPath,
			)
			if (normalized === '/' && !this.options.rootPath) {
				const folders = new Set(listed.folders)
				folders.add(AGENTS_VAULT_PATH)
				folders.add(normalizePath(this.vault.configDir))
				return { files: listed.files, folders: [...folders] }
			}
			return listed
		}

		const target =
			adapterPath === ''
				? this.vault.getRoot()
				: this.vault.getAbstractFileByPath(adapterPath)
		if (!(target instanceof TFolder)) {
			if (this.isInternalDirectory(normalized)) {
				return { files: [], folders: [] }
			}
			throw new Error(`ENOTDIR: not a directory, scandir '${inputPath}'`)
		}
		const files: string[] = []
		const folders: string[] = []
		for (const child of target.children) {
			if (child instanceof TFile) files.push(child.path)
			if (child instanceof TFolder) folders.push(child.path)
		}
		if (normalized === '/' && !this.options.rootPath) {
			folders.push(AGENTS_VAULT_PATH, normalizePath(this.vault.configDir))
		}
		return { files, folders }
	}

	private recordPath(inputPath: string) {
		this.pathIndex.recordPath(inputPath)
	}

	private forgetPath(inputPath: string) {
		this.pathIndex.forgetPath(inputPath)
	}

	private assertExists(path: string) {
		return this.exists(path).then((exists) => {
			if (!exists) {
				throw new Error(`ENOENT: no such file or directory, access '${path}'`)
			}
		})
	}

	async readFile(
		path: string,
		options?: ReadFileOptions | BufferEncoding,
	): Promise<string> {
		return decodeContent(await this.readFileBuffer(path), options)
	}

	async readFileBuffer(path: string): Promise<Uint8Array> {
		const result = await this.readInternal(path)
		this.onRead?.(this.toVaultPath(path))
		return result
	}

	private async readInternal(path: string): Promise<Uint8Array> {
		const stat = await this.stat(path)
		if (!stat.isFile) {
			throw new Error(
				`EISDIR: illegal operation on a directory, read '${path}'`,
			)
		}
		return new Uint8Array(
			await readLocalBinary(this.vault, this.toVaultPath(path)),
		)
	}

	private async writeFileInternal(
		normalized: string,
		content: FileContent,
		options?: WriteFileOptions | BufferEncoding,
	): Promise<void> {
		this.assertWritable(normalized)
		const vaultPath = this.toVaultPath(normalized)
		const existingVaultFile =
			!isAdapterPath(this.vault, vaultPath) &&
			this.vault.getAbstractFileByPath(vaultPath) instanceof TFile
		if (!existingVaultFile) {
			await this.mkdirInternal(pathPosix.dirname(normalized), {
				recursive: true,
			})
		}
		const encoded = encodeContent(content, options)
		await writeLocalBinary(this.vault, vaultPath, toArrayBuffer(encoded))
		this.recordPath(normalized)
		this.notifyWrite(normalized)
	}

	async writeFile(
		path: string,
		content: FileContent,
		options?: WriteFileOptions | BufferEncoding,
	): Promise<void> {
		const normalized = normalizeVirtualPath(path)
		this.assertWritable(normalized)
		await this.checkPermission({ kind: 'write', path: normalized })
		await this.writeFileInternal(normalized, content, options)
	}

	async appendFile(
		path: string,
		content: FileContent,
		options?: WriteFileOptions | BufferEncoding,
	): Promise<void> {
		const normalized = normalizeVirtualPath(path)
		this.assertWritable(normalized)
		await this.checkPermission({ kind: 'write', path: normalized })
		const encoded = encodeContent(content, options)
		const existing = (await this.exists(normalized))
			? await this.readInternal(normalized)
			: (new Uint8Array(0) as Uint8Array)
		const merged = new Uint8Array(existing.length + encoded.length)
		merged.set(existing)
		merged.set(encoded, existing.length)
		await this.writeFileInternal(normalized, merged)
	}

	async exists(path: string): Promise<boolean> {
		const normalized = normalizeVirtualPath(path)
		if (normalized === '/') {
			return true
		}
		if (this.isInternalDirectory(normalized)) return true
		return await existsLocalPath(this.vault, this.toVaultPath(normalized))
	}

	async stat(path: string): Promise<FsStat> {
		const normalized = normalizeVirtualPath(path)
		if (normalized === '/') {
			return {
				isFile: false,
				isDirectory: true,
				isSymbolicLink: false,
				mode: DIR_MODE,
				size: 0,
				mtime: new Date(0),
			}
		}
		if (
			this.isInternalDirectory(normalized) &&
			!(await this.vault.adapter.exists(this.toVaultPath(normalized)))
		) {
			return {
				isFile: false,
				isDirectory: true,
				isSymbolicLink: false,
				mode: DIR_MODE,
				size: 0,
				mtime: new Date(0),
			}
		}
		const stat = await statVaultItem(this.vault, this.toVaultPath(normalized))
		if (!stat) {
			throw new Error(`ENOENT: no such file or directory, stat '${path}'`)
		}
		const adapterStat =
			stat.isDir && stat.mtime === undefined
				? await this.vault.adapter.stat(this.toVaultPath(normalized))
				: undefined
		return {
			isFile: !stat.isDir,
			isDirectory: stat.isDir,
			isSymbolicLink: false,
			mode: stat.isDir ? DIR_MODE : FILE_MODE,
			size: stat.isDir ? 0 : (stat.size ?? 0),
			mtime: new Date(stat.mtime ?? adapterStat?.mtime ?? 0),
		}
	}

	private async mkdirInternal(
		normalized: string,
		options?: MkdirOptions,
	): Promise<void> {
		if (normalized === '/') {
			return
		}
		if (!this.isCreatable(normalized)) this.assertWritable(normalized)
		if (!options?.recursive) {
			const parent = pathPosix.dirname(normalized)
			if (!(await this.exists(parent))) {
				throw new Error(
					`ENOENT: no such file or directory, mkdir '${normalized}'`,
				)
			}
		}
		await mkdirsVault(this.vault, this.toVaultPath(normalized))
		this.recordPath(normalized)
		this.notifyWrite(normalized)
	}

	async mkdir(path: string, options?: MkdirOptions): Promise<void> {
		const normalized = normalizeVirtualPath(path)
		if (normalized === '/') {
			return
		}
		if (!this.isCreatable(normalized)) this.assertWritable(normalized)
		await this.checkPermission({ kind: 'mkdir', path: normalized })
		await this.mkdirInternal(normalized, options)
	}

	async readdir(path: string): Promise<string[]> {
		const stat = await this.stat(path)
		if (!stat.isDirectory) {
			throw new Error(`ENOTDIR: not a directory, scandir '${path}'`)
		}
		const listed = await this.listDirectory(path)
		return [...listed.files, ...listed.folders]
			.map((item) => pathPosix.basename(normalizePath(item)))
			.sort()
	}

	async readdirWithFileTypes(path: string) {
		const stat = await this.stat(path)
		if (!stat.isDirectory) {
			throw new Error(`ENOTDIR: not a directory, scandir '${path}'`)
		}
		const listed = await this.listDirectory(path)
		return [
			...listed.files.map((item) => ({
				name: pathPosix.basename(normalizePath(item)),
				isFile: true,
				isDirectory: false,
				isSymbolicLink: false,
			})),
			...listed.folders.map((item) => ({
				name: pathPosix.basename(normalizePath(item)),
				isFile: false,
				isDirectory: true,
				isSymbolicLink: false,
			})),
		].sort((left, right) =>
			left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
		)
	}

	private async rmInternal(
		normalized: string,
		rawPath: string,
		options?: RmOptions,
	): Promise<void> {
		if (normalized === '/') {
			throw new Error(`EPERM: operation not permitted, remove '${rawPath}'`)
		}
		this.assertWritable(normalized)
		if (!(await this.exists(normalized))) {
			if (options?.force) {
				return
			}
			throw new Error(`ENOENT: no such file or directory, remove '${rawPath}'`)
		}

		const vaultPath = this.toVaultPath(normalized)
		await removeLocalPath(this.app, vaultPath, options?.recursive ?? false)
		this.forgetPath(normalized)
		this.notifyWrite(normalized)
	}

	async rm(path: string, options?: RmOptions): Promise<void> {
		const normalized = normalizeVirtualPath(path)
		if (normalized === '/') {
			throw new Error(`EPERM: operation not permitted, remove '${path}'`)
		}
		this.assertWritable(normalized)
		await this.checkPermission({ kind: 'delete', path: normalized })
		await this.rmInternal(normalized, path, options)
	}

	private async copyRecursiveInternal(
		src: string,
		dest: string,
		options?: CpOptions,
	): Promise<void> {
		const normalizedSrc = normalizeVirtualPath(src)
		const normalizedDest = normalizeVirtualPath(dest)
		const sourceStat = await this.stat(normalizedSrc)
		if (sourceStat.isDirectory) {
			if (!options?.recursive) {
				throw new Error(
					`EISDIR: illegal operation on a directory, copy '${src}'`,
				)
			}
			await this.mkdirInternal(normalizedDest, { recursive: true })
			for (const entry of await this.readdir(normalizedSrc)) {
				await this.copyRecursiveInternal(
					joinVirtualPath(normalizedSrc, entry),
					joinVirtualPath(normalizedDest, entry),
					options,
				)
			}
			return
		}

		const content = await this.readFileBuffer(normalizedSrc)
		await this.writeFileInternal(normalizedDest, content)
	}

	async cp(src: string, dest: string, options?: CpOptions): Promise<void> {
		const normalizedSrc = normalizeVirtualPath(src)
		const normalizedDest = normalizeVirtualPath(dest)
		// A copy only reads the source, so just the destination tree must be writable.
		this.assertWritable(normalizedDest)
		await this.checkPermission({
			kind: 'copy',
			src: normalizedSrc,
			dest: normalizedDest,
		})
		await this.copyRecursiveInternal(normalizedSrc, normalizedDest, options)
		this.notifyWrite(normalizedDest)
	}

	async mv(src: string, dest: string): Promise<void> {
		const normalizedSrc = normalizeVirtualPath(src)
		const normalizedDest = normalizeVirtualPath(dest)
		if (normalizedSrc === '/') {
			throw new Error(`EPERM: operation not permitted, move '${src}'`)
		}
		this.assertWritable(normalizedSrc, normalizedDest)
		await this.checkPermission({
			kind: 'move',
			src: normalizedSrc,
			dest: normalizedDest,
		})
		if (!(await this.exists(normalizedSrc))) {
			throw new Error(
				`ENOENT: no such file or directory, move '${normalizedSrc}'`,
			)
		}
		await this.mkdirInternal(pathPosix.dirname(normalizedDest), {
			recursive: true,
		})
		const sourceIsAdapterPath = isAdapterPath(
			this.vault,
			this.toVaultPath(normalizedSrc),
		)
		const destinationIsAdapterPath = isAdapterPath(
			this.vault,
			this.toVaultPath(normalizedDest),
		)
		if (sourceIsAdapterPath !== destinationIsAdapterPath) {
			await this.copyRecursiveInternal(normalizedSrc, normalizedDest, {
				recursive: true,
			})
			await this.rmInternal(normalizedSrc, src, { recursive: true })
		} else if (sourceIsAdapterPath) {
			await this.vault.adapter.rename(
				this.toVaultPath(normalizedSrc),
				this.toVaultPath(normalizedDest),
			)
			emitLocalPathChanged(this.toVaultPath(normalizedSrc))
			emitLocalPathChanged(this.toVaultPath(normalizedDest))
		} else {
			const target = this.vault.getAbstractFileByPath(
				this.toVaultPath(normalizedSrc),
			)
			if (!target) {
				throw new Error(
					`ENOENT: no such file or directory, move '${normalizedSrc}'`,
				)
			}
			await this.vault.rename(target, this.toVaultPath(normalizedDest))
			emitLocalPathChanged(this.toVaultPath(normalizedSrc))
			emitLocalPathChanged(this.toVaultPath(normalizedDest))
		}
		this.forgetPath(normalizedSrc)
		this.recordPath(normalizedDest)
		this.notifyWrite(normalizedSrc)
		this.notifyWrite(normalizedDest)
	}

	resolvePath(base: string, path: string): string {
		return normalizeVirtualPath(pathPosix.resolve(base || '/', path))
	}

	getAllPaths(): string[] {
		return this.pathIndex.getAllPaths()
	}

	async chmod(path: string, _mode: number): Promise<void> {
		this.assertWritable(path)
		await this.assertExists(path)
	}

	async symlink(_target: string, linkPath: string): Promise<void> {
		throw new Error(
			`ENOTSUP: symbolic links are not supported in vault fs, link '${linkPath}'`,
		)
	}

	async link(_existingPath: string, newPath: string): Promise<void> {
		throw new Error(
			`ENOTSUP: hard links are not supported in vault fs, link '${newPath}'`,
		)
	}

	async readlink(path: string): Promise<string> {
		throw new Error(`EINVAL: not a symbolic link, readlink '${path}'`)
	}

	async lstat(path: string): Promise<FsStat> {
		return this.stat(path)
	}

	async realpath(path: string): Promise<string> {
		await this.assertExists(path)
		return normalizeVirtualPath(path)
	}

	async utimes(path: string, _atime: Date, _mtime: Date): Promise<void> {
		const normalized = normalizeVirtualPath(path)
		this.assertWritable(normalized)
		await this.checkPermission({ kind: 'write', path: normalized })
		const stat = await this.stat(normalized)
		if (stat.isDirectory) {
			return
		}
		const content = await this.readInternal(normalized)
		await this.writeFileInternal(normalized, content)
	}
}
