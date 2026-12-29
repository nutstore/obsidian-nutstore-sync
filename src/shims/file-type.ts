import { filetypeinfo } from 'magic-bytes.js'

/** The shell's file command only needs signatures, never archive contents. */
export async function fileTypeFromBuffer(buffer: Uint8Array) {
	for (const { mime, extension } of filetypeinfo(buffer)) {
		// A single opening bracket can be a Markdown link or a wikilink.
		// Let just-bash handle text and JSON using the filename and content.
		if (!mime || !extension || mime === 'application/json') continue
		return { mime, ext: extension.replace(/^\./, '') }
	}
}
