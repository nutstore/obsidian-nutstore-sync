import { describe, expect, it } from 'vitest'
import { parseDeltaXml } from './delta'

describe('parseDeltaXml', () => {
	it('preserves leading and trailing spaces in paths while trimming cursor and metadata fields', () => {
		const xml = [
			'<?xml version="1.0" encoding="utf-8"?>',
			'<s:response xmlns:s="http://nutstore.example/nsdav">',
			'  <s:reset> false </s:reset>',
			'  <s:cursor> 00ff12 </s:cursor>',
			'  <s:hasMore>false</s:hasMore>',
			'  <s:delta>',
			'    <s:entry>',
			'      <s:path>  前置空格/示例 笔记 🌱 .md  </s:path>',
			'      <s:size>42</s:size>',
			'      <s:isDeleted>false</s:isDeleted>',
			'      <s:isDir>false</s:isDir>',
			'      <s:modified> 2026-01-02T03:04:05Z </s:modified>',
			'      <s:revision>7</s:revision>',
			'    </s:entry>',
			'  </s:delta>',
			'</s:response>',
		].join('\n')

		const { response } = parseDeltaXml(xml)
		expect(response.cursor).toBe('00ff12')
		expect(response.delta.entry).toHaveLength(1)
		expect(response.delta.entry[0]).toEqual({
			path: '  前置空格/示例 笔记 🌱 .md  ',
			size: 42,
			isDeleted: false,
			isDir: false,
			modified: '2026-01-02T03:04:05Z',
			revision: 7,
		})
	})

	it.each([
		[
			'non-empty delta without entry',
			'<s:delta><s:unexpected>value</s:unexpected></s:delta>',
			/missing <entry>/,
		],
		['empty entry element', '<s:delta><s:entry/></s:delta>', /missing fields/],
		[
			'missing path',
			'<s:delta><s:entry><s:size>1</s:size><s:isDeleted>false</s:isDeleted><s:isDir>false</s:isDir><s:modified>2026-01-02T03:04:05Z</s:modified></s:entry></s:delta>',
			/missing path/,
		],
		[
			'invalid boolean',
			'<s:delta><s:entry><s:path>/a/示例🌱.md</s:path><s:size>1</s:size><s:isDeleted>bad</s:isDeleted><s:isDir>false</s:isDir><s:modified>2026-01-02T03:04:05Z</s:modified></s:entry></s:delta>',
			/invalid isDeleted/,
		],
		[
			'invalid size',
			'<s:delta><s:entry><s:path>/a/示例🌱.md</s:path><s:size>-1</s:size><s:isDeleted>false</s:isDeleted><s:isDir>false</s:isDir><s:modified>2026-01-02T03:04:05Z</s:modified></s:entry></s:delta>',
			/invalid size/,
		],
	])(
		'rejects malformed %s instead of dropping it',
		(_name, deltaXml, error) => {
			const xml = `<?xml version="1.0" encoding="utf-8"?><s:response xmlns:s="http://nutstore.example/nsdav"><s:reset>false</s:reset><s:cursor>00ff12</s:cursor><s:hasMore>false</s:hasMore>${deltaXml}</s:response>`
			expect(() => parseDeltaXml(xml)).toThrow(error)
		},
	)

	it.each([
		[
			'invalid reset',
			'<s:reset>yes</s:reset>',
			'<s:hasMore>false</s:hasMore>',
			/invalid reset/,
		],
		[
			'invalid hasMore',
			'<s:reset>false</s:reset>',
			'<s:hasMore>unknown</s:hasMore>',
			/invalid hasMore/,
		],
	])(
		'rejects malformed response field %s',
		(_name, resetXml, hasMoreXml, error) => {
			const xml = `<?xml version="1.0" encoding="utf-8"?><s:response xmlns:s="http://nutstore.example/nsdav">${resetXml}<s:cursor>00ff12</s:cursor>${hasMoreXml}</s:response>`
			expect(() => parseDeltaXml(xml)).toThrow(error)
		},
	)
})
