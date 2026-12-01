import fs from 'fs'
import os from 'os'
import path from 'path'
import { parseDocument, cleanText, chunkText } from '../services/documentParserService.js'

const MINIMAL_PDF = `%PDF-1.1
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 92>>stream
BT /F1 12 Tf 72 720 Td (Recursion requires a base case to terminate and a recursive step.) Tj ET
endstream
endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000052 00000 n 
0000000101 00000 n 
0000000211 00000 n 
0000000351 00000 n 
trailer<</Size 6/Root 1 0 R>>
startxref
419
%%EOF`

describe('documentParserService', () => {
  const tmpFiles = []

  afterEach(() => {
    while (tmpFiles.length > 0) {
      const f = tmpFiles.pop()
      if (fs.existsSync(f)) fs.unlinkSync(f)
    }
  })

  it('extracts text and metadata from PDF files using pdf-parse v2', async () => {
    const tmpPdf = path.join(os.tmpdir(), `cognipulse-test-${Date.now()}.pdf`)
    fs.writeFileSync(tmpPdf, Buffer.from(MINIMAL_PDF))
    tmpFiles.push(tmpPdf)

    const result = await parseDocument(tmpPdf, 'Recursion_Theory_Notes.pdf')
    expect(result.text).toContain('Recursion requires a base case')
    expect(result.text).not.toContain('-- 1 of 1 --')
    expect(result.metadata.fileType).toBe('pdf')
    expect(result.metadata.pageCount).toBe(1)
  })

  it('parses plain text files and chunks with concept extraction', async () => {
    const tmpTxt = path.join(os.tmpdir(), `cognipulse-test-${Date.now()}.txt`)
    fs.writeFileSync(tmpTxt, 'Recursion solves a problem by reducing it into smaller subproblems.\n\nA base case prevents infinite recursion.')
    tmpFiles.push(tmpTxt)

    const result = await parseDocument(tmpTxt, 'notes.txt')
    const chunks = chunkText(result.text, { chunkSize: 600, overlap: 80 })
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks[0].concepts).toContain('recursion')
  })

  it('cleanText strips page markers and normalizes spacing', () => {
    const cleaned = cleanText('Hello   world\r\n-- 1 of 3 --\r\nPage 2 of 3\nNext paragraph')
    expect(cleaned).toBe('Hello world\nNext paragraph')
  })
})
