import { gzipSync, strToU8, zipSync } from 'fflate/browser'
import { Bash } from 'just-bash/browser'
import { describe, expect, it } from 'vitest'

describe('browser file command', () => {
	it('reports ZIP containers without inspecting the documents inside', async () => {
		const bash = new Bash({
			cwd: '/',
			files: {
				'/document.docx': zipSync({
					'[Content_Types].xml': strToU8(
						'<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
					),
					'word/document.xml': strToU8('<document/>'),
				}),
				'/book.epub': zipSync({ mimetype: strToU8('application/epub+zip') }),
				'/empty.bin': zipSync({}),
			},
		})

		expect(
			await bash.exec('file -b --mime-type document.docx book.epub empty.bin'),
		).toMatchObject({
			exitCode: 0,
			stderr: '',
			stdout: 'application/zip\napplication/zip\napplication/zip\n',
		})
	})

	it('recognizes binary signatures and leaves notes and JSON to text detection', async () => {
		const bash = new Bash({
			cwd: '/',
			files: {
				'/pdf.bin': strToU8('%PDF-1.4\n'),
				'/gzip.bin': gzipSync(strToU8('Hello 你好')),
				'/wiki.md': '[[笔记]]',
				'/link.md': '[notes](notes.md)',
				'/data.json': '{"key":"value"}',
			},
		})

		expect(
			await bash.exec(
				'file -b --mime-type pdf.bin gzip.bin wiki.md link.md data.json',
			),
		).toMatchObject({
			exitCode: 0,
			stderr: '',
			stdout:
				'application/pdf\napplication/gzip\ntext/markdown\ntext/markdown\napplication/json\n',
		})
	})
})
