import { readFileSync } from 'node:fs'
import katex from 'katex'

const formulas = JSON.parse(readFileSync(0, 'utf8'))
const invalid = []

for (const [index, { latex, displayMode }] of formulas.entries()) {
  try {
    // Match the notebook editor's KaTeX node views.
    katex.renderToString(latex, { displayMode, throwOnError: true, strict: false, trust: false })
  } catch (error) {
    if (!(error instanceof katex.ParseError)) throw error
    invalid.push(index)
  }
}

process.stdout.write(JSON.stringify(invalid))
