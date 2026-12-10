import { unpack } from './zip.mjs';
import { template, exampleRows, tableBlocks } from './spreadsheet.mjs';
import { plainBlocks } from './plain.mjs';
import { renderPage, cropVisual, gridLines } from './pdf-image.mjs';
import { exportBook } from './export-xlsx.mjs';

export async function runDocumentOp(args) {
  switch (args.op) {
    case 'unpack': return unpack(args.path, args.output);
    case 'template': return template(args.path);
    case 'examples': return exampleRows(args.path);
    case 'table': return tableBlocks(args.path);
    case 'plain': return plainBlocks(args.path);
    case 'render': return renderPage(args.path, args.page, args.output);
    case 'visual': return cropVisual(args.path, args.page, args.bbox, args.output);
    case 'grid_lines': return gridLines(args.path);
    case 'export': return exportBook(args.project, args.output, args.base_url);
    default: throw new Error('Unknown operation');
  }
}
